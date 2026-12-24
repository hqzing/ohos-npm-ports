import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const cli = resolve('node_modules/neostaged/dist/cli.js');
const node = process.execPath;
const core = [
  `set "SystemRoot=${process.env.SystemRoot}"`,
  `set "windir=${process.env.windir ?? process.env.SystemRoot}"`,
  `set "SystemDrive=${process.env.SystemDrive}"`,
  `set "ComSpec=${process.env.ComSpec}"`,
  `set "PATH=${dirname(node)};${process.env.SystemRoot}\\System32"`,
].join(' && ');
const cases = [
  ['node-from-path', `node task.cjs {files}`],
  ['absolute-node', `${node} task.cjs {files}`],
  ['core-environment', `${core} && ${node} task.cjs {files}`],
  ['nested-cmd', `cmd /D /S /C ${node} task.cjs {files}`],
  ['powershell', `powershell -NoProfile -Command "& '${node}' 'task.cjs'" {files}`],
  ['cmd-builtin', `echo ran>task.log {files}`],
  ['batch-args', `args.cmd txt {files}`],
];

for (const [name, command] of cases) {
  const repo = mkdtempSync(join(tmpdir(), 'neostaged-probe-'));
  const git = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  try {
    for (const args of [
      ['init', '-q'],
      ['config', 'user.email', 'probe@example.invalid'],
      ['config', 'user.name', 'Probe'],
      ['config', 'commit.gpgsign', 'false'],
    ]) {
      const result = git(args);
      if (result.status !== 0) throw new Error(result.stderr);
    }
    writeFileSync(join(repo, 'task.cjs'), "require('node:fs').appendFileSync('task.log', process.argv.slice(2).join(' ') + '\\n');\n");
    writeFileSync(join(repo, 'args.cmd'), '@echo off\r\necho mode=%1>args.log\r\nfor %%f in (%*) do echo raw=%%f clean=%%~f>>args.log\r\n');
    writeFileSync(join(repo, '.neostaged.json'), `${JSON.stringify({ tasks: { '*.txt': command } }, null, 2)}\n`);
    writeFileSync(join(repo, 'alpha.txt'), 'alpha\n');
    for (const args of [['add', '.'], ['commit', '-q', '-m', 'initial']]) {
      const result = git(args);
      if (result.status !== 0) throw new Error(result.stderr);
    }
    writeFileSync(join(repo, 'alpha.txt'), 'alpha\nchanged\n');
    const staged = git(['add', 'alpha.txt']);
    if (staged.status !== 0) throw new Error(staged.stderr);
    const result = spawnSync(node, [cli, '--cwd', repo], { encoding: 'utf8', timeout: 120000 });
    console.log(`===== ${name} / exit=${result.status} =====`);
    console.log(result.stdout);
    console.log(result.stderr);
    try {
      console.log(`task.log: ${readFileSync(join(repo, 'task.log'), 'utf8')}`);
    } catch {
      console.log('task.log: MISSING');
    }
    try {
      console.log(`args.log: ${readFileSync(join(repo, 'args.log'), 'utf8')}`);
    } catch {
      console.log('args.log: MISSING');
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}
