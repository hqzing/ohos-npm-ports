// @test-platforms: openharmony
// @test-platform-reason: The port replaces the upstream Windows-only native addon with a source-built OpenHarmony /proc implementation; desktop consumers keep using upstream.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@vscode/windows-process-tree';
const portPackage = '@ohos-npm-ports/vscode-windows-process-tree';
const missingPid = 2147483647;

function waitCallback(invoke, timeout = 15000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let synchronous = true;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('callback timed out'));
    }, timeout);
    const callback = (value) => {
      if (settled) {
        reject(new Error('callback invoked more than once'));
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (synchronous) {
        reject(new Error('callback invoked synchronously'));
        return;
      }
      resolve(value);
    };
    try {
      const returned = invoke(callback);
      if (returned !== undefined) {
        settled = true;
        clearTimeout(timer);
        reject(new Error('API must return undefined'));
        return;
      }
    } catch (error) {
      settled = true;
      clearTimeout(timer);
      reject(error);
      return;
    }
    synchronous = false;
  });
}

function findProcess(processes, pid) {
  const info = processes.find((entry) => entry.pid === pid);
  assert.ok(info, `process ${pid} is missing from the process list`);
  return info;
}

function findTreeNode(node, pid) {
  if (!node) return undefined;
  if (node.pid === pid) return node;
  for (const child of node.children ?? []) {
    const match = findTreeNode(child, pid);
    if (match) return match;
  }
  return undefined;
}

function spawnWaitingTree() {
  const script = [
    "const { spawn } = require('node:child_process');",
    "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000) /*OHOS_PROCESS_TREE_GRANDCHILD*/'], { stdio: 'ignore' });",
    "process.stdout.write(JSON.stringify({ grandchildPid: child.pid }) + '\\n');",
    'setInterval(() => {}, 1000);',
  ].join(' ');
  const child = spawn(process.execPath, ['-e', script], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('child process tree did not start'));
    }, 10000);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      clearTimeout(timer);
      try {
        const info = JSON.parse(buffer.slice(0, newline));
        resolve({ parent: child, childPid: child.pid, grandchildPid: info.grandchildPid });
      } catch (error) {
        reject(error);
      }
    });
  });
}

export default async function test({ mode, version, revision, requirePackage, resolvePackage }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'lib/index.js');
    assert.equal(pkg.types, 'typings/windows-process-tree.d.ts');
    assert.equal(pkg.gypfile, false);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.scripts, undefined);
    assert.equal(pkg.dependencies, undefined);
    assert.equal(pkg.devDependencies, undefined);
    assert.ok(pkg.files.includes('lib'));
    assert.ok(pkg.files.includes('typings'));
    assert.ok(pkg.files.includes('build/Release/windows_process_tree.node'));
  }

  const nativePath = join(packageDir, 'build', 'Release', 'windows_process_tree.node');
  assert.ok(existsSync(nativePath), 'missing packaged OpenHarmony addon');
  const nativeStat = lstatSync(nativePath);
  assert.ok(nativeStat.isFile() && !nativeStat.isSymbolicLink(), 'addon must be a regular file');
  assert.ok(nativeStat.size > 0, 'addon must not be empty');
  assert.equal(nativeStat.mode & 0o111, 0, 'addon must not be executable');
  const header = readFileSync(nativePath).subarray(0, 20);
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');

  const native = requirePackage(nativePath);
  assert.equal(typeof native.getProcessList, 'function');
  assert.equal(typeof native.getProcessCpuUsage, 'function');
  assert.throws(() => native.getProcessList(), /GetProcessList expects two arguments/);
  assert.throws(() => native.getProcessList(() => {}), /GetProcessList expects two arguments/);
  assert.throws(
    () => native.getProcessList('callback', 0),
    /first argument of GetProcessList, callback, must be a function/,
  );
  assert.throws(
    () => native.getProcessList(() => {}, 'flags'),
    /second argument of GetProcessList, flags, must be a number/,
  );
  assert.throws(() => native.getProcessCpuUsage(), /GetProcessCpuUsage expects two arguments/);
  assert.throws(() => native.getProcessCpuUsage({}, () => {}), /first argument of GetProcessCpuUsage, processList, must be an array/);
  assert.throws(
    () => native.getProcessCpuUsage([], null),
    /second argument of GetProcessCpuUsage, callback, must be a function/,
  );

  const wpc = requirePackage(upstream);
  const promises = requirePackage(`${upstream}/lib/promises`);
  for (const name of ['getAllProcesses', 'getProcessList', 'getProcessTree', 'getProcessCpuUsage', 'filterProcessList', 'buildProcessTree']) {
    assert.equal(typeof wpc[name], 'function', `missing export ${name}`);
  }
  assert.equal(wpc.ProcessDataFlag.None, 0);
  assert.equal(wpc.ProcessDataFlag.Memory, 1);
  assert.equal(wpc.ProcessDataFlag.CommandLine, 2);
  assert.equal(promises.ProcessDataFlag.CommandLine, wpc.ProcessDataFlag.CommandLine);
  for (const name of ['getAllProcesses', 'getProcessList', 'getProcessTree', 'getProcessCpuUsage']) {
    assert.equal(typeof promises[name], 'function', `missing promise export ${name}`);
  }
  const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    sharedObjects.some((file) => file.endsWith('/build/Release/windows_process_tree.node')),
    `OpenHarmony addon was not loaded: ${sharedObjects.join(', ')}`,
  );

  const children = [];
  let grandchildPid = 0;
  try {
    const tree = await spawnWaitingTree();
    children.push(tree.parent);
    grandchildPid = tree.grandchildPid;
    const selfPid = process.pid;
    const childPid = tree.childPid;

    const all = await waitCallback((callback) => wpc.getAllProcesses(callback));
    assert.ok(Array.isArray(all) && all.length > 0, 'process list must not be empty');
    const selfInfo = findProcess(all, selfPid);
    const childInfo = findProcess(all, childPid);
    const grandchildInfo = findProcess(all, grandchildPid);
    assert.equal(typeof selfInfo.name, 'string');
    assert.ok(selfInfo.name.length > 0, 'process name must not be empty');
    assert.equal(selfInfo.ppid, process.ppid);
    assert.equal(childInfo.ppid, selfPid);
    assert.equal(grandchildInfo.ppid, childPid);
    for (const info of all) {
      assert.equal(typeof info.pid, 'number');
      assert.equal(typeof info.ppid, 'number');
      assert.equal(typeof info.name, 'string');
      assert.ok(info.name.length > 0);
      assert.equal(Object.hasOwn(info, 'memory'), false);
      assert.equal(Object.hasOwn(info, 'commandLine'), false);
    }

    const withMemory = await waitCallback((callback) => wpc.getAllProcesses(callback, wpc.ProcessDataFlag.Memory));
    for (const info of withMemory) {
      assert.equal(typeof info.memory, 'number');
      assert.ok(Number.isFinite(info.memory) && info.memory >= 0);
      assert.equal(Object.hasOwn(info, 'commandLine'), false);
    }
    assert.ok(findProcess(withMemory, selfPid).memory > 0, 'self working set must be positive');
    assert.ok(findProcess(withMemory, childPid).memory > 0, 'child working set must be positive');

    const withCommandLine = await waitCallback((callback) => wpc.getAllProcesses(callback, wpc.ProcessDataFlag.CommandLine));
    for (const info of withCommandLine) {
      assert.equal(typeof info.commandLine, 'string');
      assert.equal(Object.hasOwn(info, 'memory'), false);
    }
    assert.ok(findProcess(withCommandLine, selfPid).commandLine.length > 0, 'self command line must not be empty');
    assert.match(
      findProcess(withCommandLine, grandchildPid).commandLine,
      /OHOS_PROCESS_TREE_GRANDCHILD/,
      'grandchild command line must contain its script argument',
    );

    const detailedFlag = wpc.ProcessDataFlag.Memory | wpc.ProcessDataFlag.CommandLine;
    const detailed = await waitCallback((callback) => wpc.getAllProcesses(callback, detailedFlag));
    const detailedSelf = findProcess(detailed, selfPid);
    assert.ok(detailedSelf.memory > 0);
    assert.ok(detailedSelf.commandLine.length > 0);

    const treeList = await waitCallback((callback) => wpc.getProcessList(selfPid, callback, detailedFlag));
    assert.ok(Array.isArray(treeList));
    assert.ok(treeList.some((info) => info.pid === selfPid));
    assert.ok(treeList.some((info) => info.pid === childPid));
    assert.ok(treeList.some((info) => info.pid === grandchildPid));
    if (selfPid !== 1) {
      assert.equal(treeList.some((info) => info.pid === 1), false, 'unrelated process must not be included');
    }

    const missingList = await waitCallback((callback) => wpc.getProcessList(missingPid, callback));
    assert.equal(missingList, undefined);
    const missingTree = await waitCallback((callback) => wpc.getProcessTree(missingPid, callback));
    assert.equal(missingTree, undefined);
    await assert.rejects(wpc.getProcessList.__promisify__(missingPid), /Could not find PID/);
    await assert.rejects(promises.getProcessTree(missingPid), /Could not find PID/);

    const processTree = await promises.getProcessTree(selfPid, detailedFlag);
    assert.equal(processTree.pid, selfPid);
    assert.equal(Object.hasOwn(processTree, 'ppid'), false);
    const childNode = findTreeNode(processTree, childPid);
    const grandchildNode = findTreeNode(processTree, grandchildPid);
    assert.ok(childNode, 'child node is missing from process tree');
    assert.ok(grandchildNode, 'grandchild node is missing from process tree');
    assert.ok(childNode.memory > 0);
    assert.ok(childNode.commandLine.length > 0);
    assert.ok(grandchildNode.memory > 0);
    assert.match(grandchildNode.commandLine, /OHOS_PROCESS_TREE_GRANDCHILD/);

    const filteredDefault = wpc.filterProcessList(selfPid, all);
    assert.ok(filteredDefault.some((info) => info.pid === grandchildPid));
    const filteredDepth = wpc.filterProcessList(selfPid, all, 1);
    assert.ok(filteredDepth.some((info) => info.pid === childPid));
    assert.equal(filteredDepth.some((info) => info.pid === grandchildPid), false);
    assert.deepEqual(wpc.filterProcessList(selfPid, all, 0).map((info) => info.pid), [selfPid]);
    assert.deepEqual(wpc.filterProcessList(selfPid, all, -1), []);
    assert.equal(wpc.filterProcessList(missingPid, all), undefined);

    const builtDepth = wpc.buildProcessTree(selfPid, all, 1);
    assert.equal(builtDepth.pid, selfPid);
    assert.equal(Object.hasOwn(builtDepth, 'ppid'), false);
    assert.equal(findTreeNode(builtDepth, grandchildPid), undefined);
    const builtFull = wpc.buildProcessTree(selfPid, detailed);
    const builtGrandchild = findTreeNode(builtFull, grandchildPid);
    assert.ok(builtGrandchild, 'grandchild is missing from built tree');
    assert.ok(builtGrandchild.memory > 0);
    assert.match(builtGrandchild.commandLine, /OHOS_PROCESS_TREE_GRANDCHILD/);

    const [firstAll, secondAll] = await Promise.all([
      promises.getAllProcesses(),
      promises.getAllProcesses(),
    ]);
    assert.ok(firstAll.some((info) => info.pid === selfPid));
    assert.ok(secondAll.some((info) => info.pid === selfPid));

    const burner = spawn(process.execPath, ['-e', 'for (;;) {}'], { stdio: 'ignore' });
    children.push(burner);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const cpuInputs = [
      { pid: burner.pid, name: 'burner' },
      { pid: selfPid, name: 'self' },
      { pid: missingPid, name: 'missing' },
      { name: 'without-pid' },
    ];
    const cpuResults = await waitCallback((callback) => wpc.getProcessCpuUsage(cpuInputs, callback));
    assert.equal(cpuResults.length, cpuInputs.length);
    for (let index = 0; index < cpuInputs.length; index += 1) {
      assert.equal(cpuResults[index], cpuInputs[index], 'CPU results must reuse the input objects');
    }
    assert.equal(typeof cpuResults[0].cpu, 'number');
    assert.ok(Number.isFinite(cpuResults[0].cpu));
    assert.ok(cpuResults[0].cpu > 0, 'busy process must report positive CPU usage');
    if (Object.hasOwn(cpuResults[1], 'cpu')) {
      assert.equal(typeof cpuResults[1].cpu, 'number');
      assert.ok(Number.isFinite(cpuResults[1].cpu) && cpuResults[1].cpu >= 0);
    }
    assert.equal(Object.hasOwn(cpuResults[2], 'cpu'), false);
    assert.equal(Object.hasOwn(cpuResults[3], 'cpu'), false);

    const promiseInputs = [{ pid: selfPid }];
    const promiseCpu = await promises.getProcessCpuUsage(promiseInputs);
    assert.equal(promiseCpu.length, 1);
    assert.equal(promiseCpu[0], promiseInputs[0]);
    assert.equal(typeof promiseCpu[0].cpu, 'number');
    assert.ok(Number.isFinite(promiseCpu[0].cpu) && promiseCpu[0].cpu >= 0);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeLoader: true,
        processList: true,
        processTree: true,
        processFiltering: true,
        memory: true,
        commandLine: true,
        cpuUsage: true,
        argumentValidation: true,
      },
      assets: [],
    };
  } finally {
    for (const child of children) {
      try {
        child.kill('SIGKILL');
      } catch {
        // The child may already have exited.
      }
    }
    if (grandchildPid > 0) {
      try {
        process.kill(grandchildPid, 'SIGKILL');
      } catch {
        // The grandchild may already have exited.
      }
    }
  }
}
