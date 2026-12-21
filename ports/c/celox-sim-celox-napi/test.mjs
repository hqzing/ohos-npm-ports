import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@celox-sim/celox-napi';
const portPackage = '@ohos-npm-ports/celox-sim-celox-napi';
const nativeBinary = 'celox.openharmony-arm64.node';

const ADDER_SOURCE = `
module Adder (
    a: input logic<8>,
    b: input logic<8>,
    sum: output logic<9>,
) {
    always_comb {
        sum = a + b;
    }
}
`;

const TESTBENCH_SOURCE = `
module Counter_tb (
    clk: input  clock    ,
    rst: input  reset    ,
    cnt: output logic<32>,
) {
    always_ff {
        if_reset {
            cnt = 0;
        } else {
            cnt += 1;
        }
    }
}

#[test(t)]
module CounterTbPass {
    inst clk: $tb::clock_gen;
    inst rst: $tb::reset_gen(clk);
    var cnt: logic<32>;
    inst dut: Counter_tb (clk, rst, cnt);
    initial {
        rst.assert();
        clk.next(10);
        $assert(cnt == 32'd10);
        $finish();
    }
}

#[test(t)]
module CounterTbFail {
    inst clk: $tb::clock_gen;
    inst rst: $tb::reset_gen(clk);
    var cnt: logic<32>;
    inst dut: Counter_tb (clk, rst, cnt);
    initial {
        rst.assert();
        clk.next(5);
        $assert(cnt == 32'd99, "expected failure");
        $finish();
    }
}
`;

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'build-only scripts must be removed');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
    }
    const binaryPath = join(packageDir, nativeBinary);
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'OpenHarmony binding must be ELF');
    assert.equal(header[4], 2, 'OpenHarmony binding must be 64-bit');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    const loader = readFileSync(join(packageDir, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must select the packaged OpenHarmony binding');
  }

  const api = requirePackage(upstream);
  const esm = await importPackage(upstream);
  assert.equal(api.__napiBindingTarget, 'native');
  assert.equal((esm.default ?? esm).__napiBindingTarget, 'native');
  for (const name of [
    'NativeSimulationCheckpoint',
    'NativeSimulationHandle',
    'NativeSimulatorCheckpoint',
    'NativeSimulatorHandle',
    'clearJitCache',
    'genTs',
    'genTsFromSource',
    'runTest',
    'runTestFromProject',
    'runTestWithFrontendArtifact',
  ]) {
    assert.ok(api[name], `missing public export ${name}`);
  }
  assert.equal(typeof api.genTs, 'function');
  assert.equal(typeof api.runTestFromProject, 'function');
  assert.equal(typeof api.runTestWithFrontendArtifact, 'function');
  assert.equal(typeof api.clearJitCache, 'function');

  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(loaded.length > 0, 'no native binding was loaded');
    if (process.platform === 'openharmony') {
      const selected = loaded.find((file) => file.endsWith(`/${nativeBinary}`));
      assert.ok(selected, `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`);
    }
  }

  const generated = JSON.parse(api.genTsFromSource([{
    path: 'src/Adder.sv',
    content: 'module Adder(input logic [15:0] a, input logic [15:0] b, output logic [16:0] sum); always_comb sum = a + b; endmodule',
  }]));
  assert.equal(generated.modules.length, 1);
  assert.equal(generated.modules[0].moduleName, 'Adder');
  assert.equal(generated.modules[0].sourceFile, 'src/Adder.sv');
  assert.equal(generated.modules[0].ports.a.direction, 'input');
  assert.equal(generated.modules[0].ports.a.width, 16);
  assert.equal(generated.modules[0].ports.sum.direction, 'output');
  assert.equal(generated.modules[0].ports.sum.width, 17);
  assert.match(generated.modules[0].dtsContent, /readonly sum: bigint;/);

  const pass = api.runTest([{ path: 'counter.veryl', content: TESTBENCH_SOURCE }], 'CounterTbPass');
  assert.equal(pass.passed, true, pass.error);
  assert.equal(pass.assertions.length, 1);
  assert.equal(pass.assertions[0].passed, true);
  assert.ok(pass.assertions[0].line > 0, 'assertion result must include source location');

  const fail = api.runTest([{ path: 'counter.veryl', content: TESTBENCH_SOURCE }], 'CounterTbFail');
  assert.equal(fail.passed, false);
  assert.equal(fail.assertions.length, 1);
  assert.equal(fail.assertions[0].passed, false);
  assert.equal(new TextDecoder().decode(fail.assertions[0].message), 'expected failure');

  const handle = new api.NativeSimulationHandle([
    { path: 'src/Adder.veryl', content: ADDER_SOURCE },
  ], 'Adder', null);
  let sumValue;
  try {
    const layout = JSON.parse(handle.layoutJson);
    const events = JSON.parse(handle.eventsJson);
    assert.equal(layout.a.width, 8);
    assert.equal(layout.b.width, 8);
    assert.equal(layout.sum.width, 9);
    assert.deepEqual(events, {});
    const memory = handle.sharedMemory();
    const view = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
    view.setUint8(layout.a.offset, 41);
    view.setUint8(layout.b.offset, 7);
    handle.noteHostWrites();
    handle.evalComb();
    sumValue = view.getUint16(layout.sum.offset, true);
    assert.equal(sumValue, 48);
    view.setUint8(layout.a.offset, 0xff);
    view.setUint8(layout.b.offset, 0xff);
    handle.noteHostWrites();
    handle.evalComb();
    assert.equal(view.getUint16(layout.sum.offset, true), 0x01fe);
    assert.equal(handle.time(), 0);
    assert.equal(handle.totalSize > 0, true);
  } finally {
    handle.dispose();
  }

  return {
    result: {
      exports: true,
      bindingTarget: api.__napiBindingTarget,
      genTs: {
        module: generated.modules[0].moduleName,
        ports: {
          a: generated.modules[0].ports.a.width,
          sum: generated.modules[0].ports.sum.width,
        },
      },
      testbench: { passing: pass.passed, failing: fail.passed },
      simulation: { sum: sumValue },
    },
    assets: [],
  };
}
