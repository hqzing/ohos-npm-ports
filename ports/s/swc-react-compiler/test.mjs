import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@swc/react-compiler';
const portPackage = '@ohos-npm-ports/swc-react-compiler';
const nativeBinary = 'react-compiler.openharmony-arm64.node';

function hostSuffix() {
  if (process.platform === 'darwin') return `darwin-${process.arch}`;
  if (process.platform === 'win32') return `win32-${process.arch}-msvc`;
  if (process.platform === 'linux') {
    const glibc = process.report?.getReport?.()?.header?.glibcVersionRuntime;
    return `linux-${process.arch}-${glibc ? 'gnu' : 'musl'}`;
  }
  return `${process.platform}-${process.arch}`;
}

const REF_ACCESS_SOURCE = `
import { useRef } from 'react';

function App() {
    const ref = useRef(1);
    return ref.current;
}
`;

const SET_STATE_IN_EFFECT_SOURCE = `
import { useEffect, useState } from 'react';

export function Mirror({ value }) {
    const [copy, setCopy] = useState(value);
    useEffect(() => {
        setCopy(value);
    }, [value]);
    return <span>{copy}</span>;
}
`;

const JSX_SYNTAX = { syntax: 'ecmascript', jsx: true };

const WRAPPED_COMPONENT = Buffer.from(`
import * as React from "react";

export const Button = React.forwardRef((props, ref) => (
    <button ref={ref} {...props} />
));
`);

const MEMBER_HOOK = Buffer.from(`
import * as React from "react";

export function useCounter() {
    return React.useState(0);
}
`);

export default async function test({ importPackage, requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const root = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    const binaryPath = join(root, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assert.ok(
      readFileSync(binaryPath).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
      'OpenHarmony binding is not an ELF file',
    );
  }

  const cjs = requirePackage(upstream);
  const esm = await importPackage(upstream);
  for (const name of ['isReactCompilerRequired', 'isReactCompilerRequiredSync', 'lint', 'lintSync']) {
    assert.equal(typeof cjs[name], 'function', `missing CJS export ${name}`);
    assert.equal(typeof esm[name], 'function', `missing ESM export ${name}`);
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => file.replaceAll('\\', '/'));
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = join(root, nativeBinary).replaceAll('\\', '/');
    assert.ok(loadedBindings.includes(expected), `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`);
  } else {
    const expected = `react-compiler.${hostSuffix()}.node`;
    assert.ok(loadedBindings.some((file) => file.endsWith(`/${expected}`)), `native binding for ${expected} was not loaded: ${loadedBindings.join(', ')}`);
  }

  const diagnostics = cjs.lintSync(REF_ACCESS_SOURCE);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0].severity, 'error');
  assert.equal(diagnostics[0].ruleId, 'refs');
  assert.equal(diagnostics[0].category, 'Refs');
  assert.deepEqual(cjs.lintSync('const x = 1;'), []);
  assert.deepEqual(await cjs.lint(REF_ACCESS_SOURCE), diagnostics);
  assert.equal(cjs.lintSync(REF_ACCESS_SOURCE, { syntax: 'ecmascript', jsx: true })[0].ruleId, 'refs');

  assert.deepEqual(cjs.lintSync(SET_STATE_IN_EFFECT_SOURCE, JSX_SYNTAX), []);
  const setStateOptions = { environment: { validateNoSetStateInEffects: true } };
  const setStateDiagnostics = cjs.lintSync(SET_STATE_IN_EFFECT_SOURCE, JSX_SYNTAX, setStateOptions);
  assert.equal(setStateDiagnostics.length, 1);
  assert.equal(setStateDiagnostics[0].ruleId, 'set-state-in-effect');
  assert.deepEqual(await cjs.lint(SET_STATE_IN_EFFECT_SOURCE, JSX_SYNTAX, setStateOptions), setStateDiagnostics);
  assert.throws(
    () => cjs.lintSync('const x = 1;', undefined, { environment: { unknown: true } }),
    /invalid `options`/,
  );

  assert.equal(cjs.isReactCompilerRequiredSync(WRAPPED_COMPONENT), true);
  assert.equal(await cjs.isReactCompilerRequired(MEMBER_HOOK), true);
  assert.equal(cjs.isReactCompilerRequiredSync(Buffer.from('export const answer = 42;')), false);
  assert.equal(cjs.isReactCompilerRequiredSync(Buffer.from('const value = <number>0;')), true);

  assert.deepEqual(esm.lintSync(REF_ACCESS_SOURCE), diagnostics);
  assert.equal(esm.isReactCompilerRequiredSync(Buffer.from('export const answer = 42;')), false);

  const binding = process.platform === 'openharmony' && mode === 'overrides'
    ? nativeBinary
    : `react-compiler.${hostSuffix()}.node`;
  return {
    result: {
      diagnostics: diagnostics.map(({ severity, ruleId, category }) => ({ severity, ruleId, category })),
      nonReactDiagnostics: 0,
      optInRule: setStateDiagnostics[0].ruleId,
      unknownOptionsRejected: true,
      required: {
        wrapped: true,
        memberHook: true,
        plain: false,
        parseFailure: true,
      },
      asyncMatchesSync: true,
      esmMatchesCjs: true,
      binding,
    },
    assets: [],
  };
}
