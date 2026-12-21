// @test-platforms: openharmony
// @test-platform-reason: The port ships an OpenHarmony arm64 N-API addon and the companion ROS 2 Humble CycloneDDS runtime; desktop consumers use the upstream package.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const upstream = 'rclnodejs';
const portPackage = '@ohos-npm-ports/rclnodejs';
const runtimePackage = '@ohos-ports/rclnodejs-ros2-runtime';
const runtimeVersion = '2.3.0-beta.0';
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  resolvePackage,
  run,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    const packageRoot = join(manifestPath, '..');
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(pkg.scripts?.install, undefined, 'install script must be removed');
    assert.equal(pkg.scripts?.postinstall, undefined, 'postinstall script must be removed');
    assert.equal(pkg.scripts?.prepare, undefined, 'prepare script must be removed');
    assert.equal(pkg.optionalDependencies?.[runtimePackage], runtimeVersion, 'runtime dependency must be pinned');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('build/Release/rclnodejs.node'));
    assert.ok(pkg.files.includes('generated'));
    assert.ok(!pkg.files.includes('binding.gyp'), 'binding.gyp must not trigger implicit node-gyp builds');
    assert.ok(!existsSync(join(manifestPath, '..', 'binding.gyp')), 'binding.gyp must not be installed');

    const addon = join(packageRoot, 'build', 'Release', 'rclnodejs.node');
    assert.ok(existsSync(addon), 'OpenHarmony addon is missing');
    const stat = lstatSync(addon);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'addon must be a regular file');
    assert.ok(stat.size > 0, 'addon must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'addon must not be executable');
    const header = readFileSync(addon).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'addon must be 64-bit ELF');
    assert.equal(header[5], 1, 'addon must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
  }

  // The OpenHarmony port defaults to the bundled Humble/CycloneDDS runtime
  // when callers have not sourced a ROS 2 environment.
  delete process.env.ROS_DISTRO;
  delete process.env.RMW_IMPLEMENTATION;

  const rclnodejs = requirePackage(upstream);
  assert.equal(typeof rclnodejs.init, 'function');
  assert.equal(typeof rclnodejs.createNode, 'function');
  assert.equal(rclnodejs.DistroUtils.getDistroName(), 'humble');
  assert.equal(rclnodejs.RMWUtils.getRMWName(), 'rmw_cyclonedds_cpp');

  const esmScript = `
import assert from 'node:assert/strict';
import rclnodejs from 'rclnodejs';
assert.equal(typeof rclnodejs.init, 'function');
assert.equal(rclnodejs.DistroUtils.getDistroName(), 'humble');
assert.equal(rclnodejs.RMWUtils.getRMWName(), 'rmw_cyclonedds_cpp');
`;
  const esmResult = run(process.execPath, ['--input-type=module', '-'], {
    cwd: projectDir,
    input: esmScript,
    capture: true,
    env: { ROS_DISTRO: undefined, RMW_IMPLEMENTATION: undefined },
  });
  assert.equal(esmResult.code, 0, `ESM entry failed: ${esmResult.stderr}`);

  const message = rclnodejs.createMessage('std_msgs/msg/String');
  message.data = 'OpenHarmony';
  assert.equal(message.toPlainObject().data, 'OpenHarmony');
  const schema = rclnodejs.getMessageSchema('std_msgs/msg/String');
  assert.equal(schema.messageType, 'std_msgs/msg/String');
  assert.deepEqual(rclnodejs.getFieldNames('std_msgs/msg/String'), ['data']);

  let node;
  let lifecycleNode;
  let topicResult = [];
  let timerTicks = 0;
  let serviceReply = null;
  let actionReply = null;
  let actionFeedback = [];
  let lifecycleState = null;
  try {
    await rclnodejs.init();
    const context = rclnodejs.Context.defaultContext();
    assert.equal(context.domainId, 0n);
    node = rclnodejs.createNode('ohos_rclnodejs_test');
    assert.equal(node.name(), 'ohos_rclnodejs_test');

    const spinUntil = async (label, predicate, timeout = 10000) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        rclnodejs.spinOnce(node);
        if (predicate()) return;
        await delay(10);
      }
      throw new Error(`Timed out waiting for ${label}`);
    };

    // Timers, publishers, and subscriptions.
    const tickTimer = node.createTimer(30n, () => {
      timerTicks += 1;
    });
    const publisher = node.createPublisher('std_msgs/msg/String', '/ohos_rclnodejs_test/chatter');
    const subscriber = node.createSubscription('std_msgs/msg/String', '/ohos_rclnodejs_test/chatter', (received) => {
      topicResult.push(received.data);
    });
    let publishCount = 0;
    const publishTimer = node.createTimer(50n, () => {
      publishCount += 1;
      publisher.publish(`frame-${publishCount}`);
    });
    await spinUntil('topic messages and timers', () => topicResult.length >= 2 && timerTicks >= 2);
    tickTimer.cancel();
    publishTimer.cancel();
    assert.ok(timerTicks >= 2);
    assert.ok(topicResult[0].startsWith('frame-'));
    assert.ok(topicResult[1].startsWith('frame-'));

    // Services.
    const Trigger = rclnodejs.require('std_srvs/srv/Trigger');
    node.createService('std_srvs/srv/Trigger', '/ohos_rclnodejs_test/trigger', (request, response) => {
      response.success = true;
      response.message = 'pong';
      return response;
    });
    const client = node.createClient('std_srvs/srv/Trigger', '/ohos_rclnodejs_test/trigger');
    await spinUntil('service server availability', () => client.isServiceServerAvailable());
    client.sendRequest(new Trigger.Request(), (response) => {
      serviceReply = response;
    });
    await spinUntil('service response', () => serviceReply !== null);
    assert.equal(serviceReply.success, true);
    assert.equal(serviceReply.message, 'pong');

    // Parameters.
    node.declareParameter(new rclnodejs.Parameter('answer', rclnodejs.ParameterType.PARAMETER_INTEGER, 42n));
    const setResult = node.setParameter(
      new rclnodejs.Parameter('answer', rclnodejs.ParameterType.PARAMETER_INTEGER, 43n)
    );
    assert.equal(setResult.successful, true);
    assert.equal(node.getParameter('answer').value, 43n);
    node.declareParameter(new rclnodejs.Parameter('greeting', rclnodejs.ParameterType.PARAMETER_STRING, 'hello'));
    assert.equal(node.getParameter('greeting').value, 'hello');
    assert.ok(node.getParameterNames().includes('answer'));

    // Actions with feedback and Fibonacci result.
    const Fibonacci = rclnodejs.require('test_msgs/action/Fibonacci');
    let acceptedCallbacks = 0;
    const server = new rclnodejs.ActionServer(
      node,
      Fibonacci,
      '/ohos_rclnodejs_test/fibonacci',
      async (goalHandle) => {
        const order = goalHandle.request.order;
        const sequence = [0, 1];
        while (sequence.length < order) {
          sequence.push(sequence[sequence.length - 1] + sequence[sequence.length - 2]);
        }
        const feedback = new Fibonacci.Feedback();
        feedback.sequence = sequence.slice(0, 2);
        goalHandle.publishFeedback(feedback);
        const result = new Fibonacci.Result();
        result.sequence = sequence.slice(0, order);
        goalHandle.succeed();
        return result;
      },
      () => rclnodejs.GoalResponse.ACCEPT,
      (goalHandle) => {
        acceptedCallbacks += 1;
        goalHandle.execute();
      },
      () => rclnodejs.CancelResponse.ACCEPT,
      { resultTimeout: 30 }
    );
    const actionClient = new rclnodejs.ActionClient(node, Fibonacci, '/ohos_rclnodejs_test/fibonacci');
    await spinUntil('action server availability', () => actionClient.isActionServerAvailable());
    const goal = new Fibonacci.Goal();
    goal.order = 5;
    let goalHandle;
    let goalError;
    actionClient
      .sendGoal(goal, (feedback) => {
        actionFeedback.push(Array.from(feedback.sequence));
      })
      .then(
        (handle) => {
          goalHandle = handle;
        },
        (error) => {
          goalError = error;
        }
      );
    await spinUntil('goal accepted', () => goalHandle !== undefined || goalError !== undefined);
    if (goalError) throw goalError;
    assert.equal(goalHandle.isAccepted(), true);
    let resultError;
    goalHandle.getResult().then(
      (result) => {
        actionReply = result;
      },
      (error) => {
        resultError = error;
      }
    );
    await spinUntil('action result', () => actionReply !== null || resultError !== undefined);
    if (resultError) throw resultError;
    assert.deepEqual(Array.from(actionReply.sequence), [0, 1, 1, 2, 3]);
    assert.deepEqual(actionFeedback[0], [0, 1]);
    assert.equal(acceptedCallbacks, 1);
    assert.equal(typeof server.destroy, 'function');

    // Lifecycle node state machine.
    lifecycleNode = rclnodejs.createLifecycleNode('ohos_rclnodejs_lifecycle_test');
    lifecycleState = lifecycleNode.currentState.label;
    assert.equal(lifecycleState, 'unconfigured');
    assert.ok(lifecycleNode.transitions.length > 0);
    lifecycleNode.destroy();
    lifecycleNode = undefined;
  } finally {
    if (lifecycleNode) lifecycleNode.destroy();
    if (node) node.destroy();
    if (!rclnodejs.isShutdown()) await rclnodejs.shutdown();
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      defaultDistro: 'humble',
      defaultRmw: 'rmw_cyclonedds_cpp',
      nativeLoaded: true,
      timerTicks,
      topicMessages: topicResult.length,
      serviceCall: true,
      parameters: true,
      actionFibonacci: Array.from(actionReply.sequence),
      actionFeedback: actionFeedback[0],
      lifecycleState,
    },
    assets: [],
  };
}
