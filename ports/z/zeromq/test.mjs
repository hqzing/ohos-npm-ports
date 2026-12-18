import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = 'zeromq';
const portPackage = '@ohos-npm-ports/zeromq';
const timeoutMs = 15000;
const requireCache = createRequire(import.meta.url).cache;

function withTimeout(promise, label, ms = timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function testReqRep(zmq) {
  const rep = new zmq.Reply({ linger: 0, receiveTimeout: timeoutMs, sendTimeout: timeoutMs });
  const req = new zmq.Request({ linger: 0, receiveTimeout: timeoutMs, sendTimeout: timeoutMs });
  try {
    await rep.bind('tcp://127.0.0.1:*');
    const address = rep.lastEndpoint;
    assert.match(address, /^tcp:\/\/127\.0\.0\.1:\d+$/);
    req.connect(address);
    const request = rep.receive();
    await req.send(['hello', Buffer.from('OpenHarmony'), 42]);
    const parts = await request;
    assert.equal(parts.length, 3);
    assert.equal(parts[0].toString('utf8'), 'hello');
    assert.equal(parts[1].toString('utf8'), 'OpenHarmony');
    assert.equal(parts[2].toString('utf8'), '42');
    await rep.send(['world', Buffer.from([0, 1, 2, 255])]);
    const reply = await req.receive();
    assert.equal(reply.length, 2);
    assert.equal(reply[0].toString('utf8'), 'world');
    assert.deepEqual([...reply[1]], [0, 1, 2, 255]);
  } finally {
    req.close();
    rep.close();
  }
}

async function testPushPull(zmq) {
  const pull = new zmq.Pull({ linger: 0, receiveTimeout: timeoutMs });
  const push = new zmq.Push({ linger: 0, sendTimeout: timeoutMs });
  try {
    await pull.bind('tcp://127.0.0.1:*');
    push.connect(pull.lastEndpoint);
    const messages = [['single'], ['a', 'b'], ['b', Buffer.from('two')], [Buffer.alloc(0)]];
    for (const message of messages) {
      await push.send(message);
    }
    for (const expected of messages) {
      const got = await pull.receive();
      assert.equal(got.length, expected.length);
      for (let index = 0; index < expected.length; index += 1) {
        assert.deepEqual(Buffer.from(got[index]), Buffer.from(expected[index]));
      }
    }
  } finally {
    push.close();
    pull.close();
  }
}

async function testPubSub(zmq) {
  const xpub = new zmq.XPublisher({ linger: 0, receiveTimeout: timeoutMs, sendTimeout: timeoutMs });
  const xsub = new zmq.XSubscriber({ linger: 0, receiveTimeout: timeoutMs, sendTimeout: timeoutMs });
  try {
    await xpub.bind('tcp://127.0.0.1:*');
    xsub.connect(xpub.lastEndpoint);
    const subscription = xpub.receive();
    await xsub.send(Buffer.concat([Buffer.from([1]), Buffer.from('news')]));
    const [subMessage] = await subscription;
    assert.equal(subMessage[0], 1);
    assert.equal(subMessage.subarray(1).toString('utf8'), 'news');
    const incoming = xsub.receive();
    await xpub.send(['news', 'OpenHarmony']);
    const parts = await incoming;
    assert.equal(parts[0].toString('utf8'), 'news');
    assert.equal(parts[1].toString('utf8'), 'OpenHarmony');

    const pub = new zmq.Publisher({ linger: 0, sendTimeout: timeoutMs });
    const sub = new zmq.Subscriber({ linger: 0, receiveTimeout: timeoutMs });
    try {
      await pub.bind('tcp://127.0.0.1:*');
      sub.connect(pub.lastEndpoint);
      sub.subscribe('topic');
      let received = false;
      const sender = (async () => {
        while (!received) {
          await pub.send(['topic', 'message']);
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      })();
      try {
        const filtered = await sub.receive();
        received = true;
        assert.equal(filtered[0].toString('utf8'), 'topic');
        assert.equal(filtered[1].toString('utf8'), 'message');
      } finally {
        received = true;
        await sender;
      }
    } finally {
      sub.close();
      pub.close();
    }
  } finally {
    xsub.close();
    xpub.close();
  }
}

async function testInprocPair(zmq) {
  const endpoint = `inproc://zeromq-port-pair-${process.pid}`;
  const pairA = new zmq.Pair({ linger: 0, receiveTimeout: timeoutMs });
  const pairB = new zmq.Pair({ linger: 0, receiveTimeout: timeoutMs });
  try {
    await pairB.bind(endpoint);
    pairA.connect(endpoint);
    const request = pairB.receive();
    await pairA.send('ping');
    assert.equal((await request)[0].toString('utf8'), 'ping');
    const response = pairA.receive();
    await pairB.send('pong');
    assert.equal((await response)[0].toString('utf8'), 'pong');
  } finally {
    pairA.close();
    pairB.close();
  }
}

async function testRouterDealer(zmq) {
  const router = new zmq.Router({ linger: 0, receiveTimeout: timeoutMs, sendTimeout: timeoutMs });
  const dealer = new zmq.Dealer({ linger: 0, receiveTimeout: timeoutMs, sendTimeout: timeoutMs });
  try {
    await router.bind('tcp://127.0.0.1:*');
    dealer.routingId = 'worker-1';
    dealer.connect(router.lastEndpoint);
    const request = router.receive();
    await dealer.send(['job', 'payload']);
    const frames = await request;
    assert.equal(frames.length, 3);
    assert.equal(frames[0].toString('utf8'), 'worker-1');
    assert.equal(frames[1].toString('utf8'), 'job');
    assert.equal(frames[2].toString('utf8'), 'payload');
    const response = dealer.receive();
    await router.send([frames[0], 'done']);
    assert.equal((await response)[0].toString('utf8'), 'done');
  } finally {
    dealer.close();
    router.close();
  }
}

async function testProxy(zmq) {
  const front = new zmq.Router({ linger: 0, receiveTimeout: timeoutMs, sendTimeout: timeoutMs });
  const back = new zmq.Dealer({ linger: 0, receiveTimeout: timeoutMs, sendTimeout: timeoutMs });
  const worker = new zmq.Reply({ linger: 0, receiveTimeout: timeoutMs, sendTimeout: timeoutMs });
  const client = new zmq.Request({ linger: 0, receiveTimeout: timeoutMs, sendTimeout: timeoutMs });
  let proxy;
  let running;
  try {
    await front.bind('tcp://127.0.0.1:*');
    await back.bind('tcp://127.0.0.1:*');
    proxy = new zmq.Proxy(front, back);
    running = proxy.run();
    worker.connect(back.lastEndpoint);
    client.connect(front.lastEndpoint);
    const request = worker.receive();
    await client.send('through-proxy');
    const frames = await request;
    assert.equal(frames[0].toString('utf8'), 'through-proxy');
    await worker.send('proxied-reply');
    const reply = await client.receive();
    assert.equal(reply[0].toString('utf8'), 'proxied-reply');
    worker.close();
    client.close();
    proxy.terminate();
    await withTimeout(running, 'proxy termination');
    proxy = undefined;
    running = undefined;
  } finally {
    if (!worker.closed) worker.close();
    if (!client.closed) client.close();
    if (proxy) {
      try {
        proxy.terminate();
      } catch {
        // The proxy may already have terminated during a failing assertion.
      }
    }
    if (running) {
      await withTimeout(running, 'proxy cleanup').catch(() => {});
    }
    front.close();
    back.close();
  }
}

async function testDraft(requirePackage, zmq) {
  assert.equal(zmq.capability.draft, true);
  const draft = requirePackage('zeromq/draft.js');
  assert.equal(typeof draft.Server, 'function');
  assert.equal(typeof draft.Client, 'function');
  const server = new draft.Server({ linger: 0, receiveTimeout: timeoutMs, sendTimeout: timeoutMs });
  const client = new draft.Client({ linger: 0, receiveTimeout: timeoutMs, sendTimeout: timeoutMs });
  try {
    await server.bind('tcp://127.0.0.1:*');
    client.connect(server.lastEndpoint);
    const request = server.receive();
    await client.send('hello-draft');
    const [message, routing] = await request;
    assert.equal(message.toString('utf8'), 'hello-draft');
    assert.equal(typeof routing.routingId, 'number');
    await server.send('reply-draft', { routingId: routing.routingId });
    const response = await client.receive();
    assert.equal(response[0].toString('utf8'), 'reply-draft');
  } finally {
    client.close();
    server.close();
  }
}

async function testCurve(zmq) {
  assert.equal(zmq.capability.curve, true);
  const serverKeys = zmq.curveKeyPair();
  const clientKeys = zmq.curveKeyPair();
  assert.match(serverKeys.publicKey, /^[\x21-\x7e]{40}$/);
  assert.match(serverKeys.secretKey, /^[\x21-\x7e]{40}$/);
  assert.match(clientKeys.publicKey, /^[\x21-\x7e]{40}$/);
  assert.notEqual(serverKeys.publicKey, clientKeys.publicKey);
  const rep = new zmq.Reply({
    linger: 0,
    receiveTimeout: timeoutMs,
    sendTimeout: timeoutMs,
    curveServer: true,
    curveSecretKey: serverKeys.secretKey,
  });
  const req = new zmq.Request({
    linger: 0,
    receiveTimeout: timeoutMs,
    sendTimeout: timeoutMs,
    curveServerKey: serverKeys.publicKey,
    curvePublicKey: clientKeys.publicKey,
    curveSecretKey: clientKeys.secretKey,
  });
  try {
    await rep.bind('tcp://127.0.0.1:*');
    req.connect(rep.lastEndpoint);
    const request = rep.receive();
    await req.send('secret-request');
    assert.equal((await request)[0].toString('utf8'), 'secret-request');
    await rep.send('secure-reply');
    assert.equal((await req.receive())[0].toString('utf8'), 'secure-reply');
  } finally {
    req.close();
    rep.close();
  }
}

async function testCompat(requirePackage) {
  const compat = requirePackage('zeromq/v5-compat');
  assert.equal(typeof compat.socket, 'function');
  const rep = compat.socket('rep');
  const req = compat.socket('req');
  try {
    await withTimeout(
      new Promise((resolve, reject) => {
        rep.bind('tcp://127.0.0.1:*', (error) => (error ? reject(error) : resolve()));
      }),
      'compat bind',
    );
    const address = rep.getsockopt('last_endpoint');
    assert.match(address, /^tcp:\/\/127\.0\.0\.1:\d+$/);
    req.connect(address);
    const request = withTimeout(
      new Promise((resolve) => {
        rep.once('message', (...parts) => resolve(parts.map((part) => part.toString('utf8'))));
      }),
      'compat request',
    );
    await withTimeout(
      new Promise((resolve, reject) => {
        req.send('compat-request', 0, (error) => (error ? reject(error) : resolve()));
      }),
      'compat send request',
    );
    assert.deepEqual(await request, ['compat-request']);
    const response = withTimeout(
      new Promise((resolve) => {
        req.once('message', (...parts) => resolve(parts.map((part) => part.toString('utf8'))));
      }),
      'compat response',
    );
    await withTimeout(
      new Promise((resolve, reject) => {
        rep.send('compat-reply', 0, (error) => (error ? reject(error) : resolve()));
      }),
      'compat send response',
    );
    assert.deepEqual(await response, ['compat-reply']);
  } finally {
    req.close();
    rep.close();
  }
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage('zeromq/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.scripts?.install, undefined);
    assert.equal(pkg.main, 'lib/index.js');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('build'));
    const manifest = JSON.parse(readFileSync(join(packageDir, 'build', 'manifest.json'), 'utf8'));
    const entries = Object.entries(manifest).map(([key, value]) => ({ config: JSON.parse(key), value }));
    const openharmony = entries.filter(({ config }) => config.os === 'openharmony');
    assert.equal(openharmony.length, 1);
    assert.equal(openharmony[0].config.arch, 'arm64');
    assert.equal(openharmony[0].config.libc, 'unknown');
    assert.equal(openharmony[0].value, 'openharmony/arm64/node/addon.node');
  }

  const zmq = requirePackage('zeromq');
  assert.match(zmq.version, /^4\.3\.\d+$/);
  assert.equal(typeof zmq.Request, 'function');
  assert.equal(typeof zmq.Reply, 'function');
  assert.equal(typeof zmq.Publisher, 'function');
  assert.equal(typeof zmq.Subscriber, 'function');
  assert.equal(typeof zmq.Router, 'function');
  assert.equal(typeof zmq.Dealer, 'function');
  assert.equal(typeof zmq.Pair, 'function');
  assert.equal(typeof zmq.Proxy, 'function');
  assert.equal(typeof zmq.curveKeyPair, 'function');
  assert.equal(zmq.capability.ipc, true);
  assert.equal(zmq.capability.draft, true);
  assert.equal(zmq.capability.curve, true);

  if (process.platform === 'openharmony') {
    const addonPath = join(packageDir, 'build', 'openharmony', 'arm64', 'node', 'addon.node');
    assert.ok(existsSync(addonPath), 'missing packaged OpenHarmony addon');
    assert.ok(
      Object.keys(requireCache).some((file) => file.endsWith(addonPath)),
      'loader did not load the packaged OpenHarmony addon',
    );
  }

  await testReqRep(zmq);
  await testPushPull(zmq);
  await testPubSub(zmq);
  await testInprocPair(zmq);
  await testRouterDealer(zmq);
  await testProxy(zmq);
  await testDraft(requirePackage, zmq);
  await testCurve(zmq);
  await testCompat(requirePackage);

  return {
    result: {
      native: true,
      capability: { ipc: true, draft: true, curve: true },
      reqRep: true,
      pushPull: true,
      pubSub: true,
      inprocPair: true,
      routerDealer: true,
      proxy: true,
      draft: true,
      curve: true,
      compat: true,
    },
    assets: [],
  };
}
