import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPort } from '../../cli/create.mjs';

const image = 'ghcr.io/ohos-node/ohos-npm-ports-ci-runner:latest';

function run(command, args) {
  execFileSync(command, args, { stdio: 'inherit' });
}

function output(command, args) {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
    }).trim();
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.stdout?.toString().trim() || error.message;
    throw new Error(`${command} ${args.join(' ')} failed: ${detail}`);
  }
}

function writeFile(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  rmSync(path, { force: true });
  writeFileSync(path, text);
}

function statePath(env = process.env) {
  if (!env.AI_PORT_STATE) throw new Error('AI_PORT_STATE is required');
  return env.AI_PORT_STATE;
}

function reportDirectory(env = process.env) {
  if (!env.AI_PORT_REPORT_DIR) throw new Error('AI_PORT_REPORT_DIR is required');
  return env.AI_PORT_REPORT_DIR;
}

function loadState(env = process.env) {
  return JSON.parse(readFileSync(statePath(env), 'utf8'));
}

function runUrl(env = process.env) {
  return `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
}

function clip(text, limit = 50000) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n\n内容过长，完整信息见流水线日志。`;
}

function readIfPresent(path) {
  if (!existsSync(path)) return '';
  if (!lstatSync(path).isFile()) throw new Error(`Expected a regular file: ${path}`);
  return readFileSync(path, 'utf8').trim();
}

function reportBody(state, env = process.env) {
  const report = readIfPresent(`${reportDirectory(env)}/report.md`);
  return report || 'AI 未生成额外报告，移植过程和验证命令见流水线日志。';
}

export function assertPortPaths(paths, portDirectory) {
  for (const path of paths) {
    if (!path.startsWith(`${portDirectory}/`)) {
      throw new Error(`AI changed a file outside ${portDirectory}: ${path}`);
    }
  }
}

export function assertPortIdentity(expected, actual) {
  for (const key of ['relative', 'pkgname', 'upstream', 'version']) {
    if (expected[key] !== actual[key]) {
      throw new Error(`The AI changed ${key} from ${expected[key]} to ${actual[key]}`);
    }
  }
}

export function openPortPrs(state, execute = output) {
  const pullRequests = JSON.parse(execute('gh', [
    'pr', 'list', '--repo', state.repository, '--base', state.base,
    '--state', 'open', '--limit', '1000', '--json', 'number,url,files',
  ]) || '[]');
  return pullRequests.filter((pr) => (pr.files ?? []).some(({ path }) => (
    path.startsWith(`${state.portDirectory}/`)
  )));
}

function changedPaths() {
  const entries = output('git', ['status', '--porcelain', '-z', '--untracked-files=all']).split('\0').filter(Boolean);
  return entries.map((entry) => {
    if (entry[0] === 'R' || entry[1] === 'R' || entry[0] === 'C' || entry[1] === 'C') {
      throw new Error(`AI port does not accept renamed or copied files: ${entry}`);
    }
    return entry.slice(3);
  });
}

function declaredSourceFiles(state, env) {
  const root = `${reportDirectory(env)}/new-files`;
  if (!existsSync(root)) return [];
  if (!lstatSync(root).isDirectory()) throw new Error('new-files must be a real directory');
  const files = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const source = join(directory, entry.name);
      if (entry.isDirectory()) {
        visit(source);
        continue;
      }
      if (!entry.isFile()) throw new Error(`New source files must be regular files: ${source}`);
      const path = relative(root, source).split(sep).join('/');
      assertPortPaths([path], state.portDirectory);
      if (output('git', ['ls-files', '--', path])) {
        throw new Error(`A declared source file already exists in the base commit: ${path}`);
      }
      const destination = resolve(env.GITHUB_WORKSPACE, path);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(source, destination);
      chmodSync(destination, lstatSync(source).mode);
      files.push(path);
    }
  };
  visit(root);
  return files.sort();
}

function restoreOwnership(env = process.env) {
  run('sudo', [
    'chown', '-R', `${process.getuid()}:${process.getgid()}`,
    env.GITHUB_WORKSPACE, reportDirectory(env),
  ]);
}

function dockerArguments(state, env = process.env, withKey = false) {
  const args = [
    'run', '--rm',
    '-v', `${env.GITHUB_WORKSPACE}:/workspace`,
    '-v', `${reportDirectory(env)}:/report`,
    '-w', '/workspace',
    '-e', `GITHUB_SHA=${state.headSha}`,
  ];
  if (withKey) args.push('-e', 'DEEPSEEK_API_KEY');
  return args;
}

async function prepare(env = process.env) {
  for (const name of ['HAS_APP_ID', 'HAS_APP_PRIVATE_KEY', 'HAS_DEEPSEEK_API_KEY']) {
    if (env[name] !== 'true') throw new Error(`Required Actions secret is not configured: ${name.slice(4)}`);
  }
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch') throw new Error('AI port only accepts manual workflow_dispatch input');
  const root = resolve(env.GITHUB_WORKSPACE);
  if (output('git', ['rev-parse', '--show-toplevel']) !== root) {
    throw new Error('AI port must run from the repository root');
  }
  if (output('git', ['status', '--porcelain'])) throw new Error('AI port requires a clean worktree');
  const permission = output('gh', [
    'api', `repos/${env.GITHUB_REPOSITORY}/collaborators/${encodeURIComponent(env.GITHUB_ACTOR)}/permission`,
    '--jq', '.permission',
  ]);
  if (!['admin', 'maintain', 'write'].includes(permission)) {
    throw new Error(`The dispatch actor does not have write permission: ${env.GITHUB_ACTOR}`);
  }

  const created = await createPort(root, env.PACKAGE_INPUT ?? '');
  const portDirectory = relative(root, created.dir).split(sep).join('/');
  const port = JSON.parse(output('cli/npm-ports', ['info', portDirectory, '--json']));
  const state = {
    repository: env.GITHUB_REPOSITORY,
    base: 'main',
    headSha: output('git', ['rev-parse', 'HEAD']),
    portDirectory,
    port,
    branch: `automation/port-${created.pkgname}-${created.version}`.replace(/[^A-Za-z0-9._/-]/g, '-'),
    title: `${created.pkgname}: add port ${created.version}`,
    runUrl: runUrl(env),
  };
  const existing = openPortPrs(state);
  if (existing.length > 0) {
    throw new Error(`${created.pkgname}: an open PR already changes this port: ${existing[0].url}`);
  }
  writeFile(statePath(env), `${JSON.stringify(state, null, 2)}\n`);
  appendFileSync(env.GITHUB_OUTPUT, `port=${portDirectory}\n`);
  console.log(`Created ${portDirectory} for ${created.upstream}@${created.version}`);
}

function promptFor(state) {
  return `你需要把 npm 包 ${state.port.upstream}@${state.port.version} 移植到 OpenHarmony，并完成一个可审查的新 port。

仓库位于 /workspace，目标目录是 ${state.portDirectory}/，基础骨架已经生成。先阅读 docs/zh-CN/contributor/port-spec.md、docs/zh-CN/contributor/verification.md，并参考现有相似 port 的实现。目标上游必须保持为 ${state.port.upstream}@${state.port.version}，不得改变 port 的发布短名、上游名称或版本。不得通过降级、删除测试、跳过检查或屏蔽错误制造成功。

只允许修改 ${state.portDirectory}/ 内的内容，不得修改其他 port、CLI、文档或工作流。中间文件必须放在 NPMBUILD_WORK_DIR。完成后，把需要提交的全部最终源文件按仓库相对路径复制到 /report/new-files/${state.portDirectory}/，至少包括 NPMBUILD 和 test.mjs，也可以包括 patches、槽位和辅助源码。宿主只使用这里显式声明的最终文件，未声明的工作区文件会作为构建产物清理。新增文件必须是普通文件，不能使用符号链接。

所有提交内容不得包含行尾空格。patch 文件中的新增空白行必须只包含“+”字符，不能写成“+ ”（加号后带空格）。复制声明文件前自行检查，宿主会执行“git diff --cached --check”，发现行尾空格会拒绝发布。

实现真实的 OpenHarmony 适配和有意义的安装后功能测试。简单 manifest 修改优先使用现有幂等辅助函数，不要维护包名、版本、revision、description 或 repository 字段。不要执行 git commit 或 git push，不要读取或输出 DEEPSEEK_API_KEY。

完成后必须实际执行并通过：
npm-ports lint ${state.portDirectory}
npm-ports package ${state.portDirectory}
npm-ports pack ${state.portDirectory} --no-build
npm-ports test ${state.portDirectory} --no-build

最后把中文简述写入 /report/report.md，不要使用标题，最多 5 个要点，每个要点一句话，概述移植内容、必要适配和真实验证，不要展开操作过程。只有真实命令通过后才能写验证成功。当前容器之外的平台不要声称已经验证，最终仍由完整 CI 验证。`;
}

function portWithAI(env = process.env) {
  const state = loadState(env);
  const reports = reportDirectory(env);
  rmSync(reports, { recursive: true, force: true });
  mkdirSync(reports, { recursive: true });
  writeFile(`${reports}/prompt.txt`, promptFor(state));
  const script = `set -e
export PATH="/workspace/cli:$PATH"
brew install -y deepseek-harness
mkdir -p /root/.dsh
printf '%s\n' 'agent-default-model:' '  provider: deepseek-official' '  model: deepseek-flash' '  reasoningEffort: high' > /root/.dsh/settings.yaml
dsh --profile headless "$(cat /report/prompt.txt)"`;
  try {
    run('docker', [
      ...dockerArguments(state, env, true),
      image, 'sh', '-lc', script,
    ]);
  } finally {
    restoreOwnership(env);
  }
  const reportPath = `${reports}/report.md`;
  const report = readIfPresent(reportPath);
  if (report && env.DEEPSEEK_API_KEY) {
    writeFile(reportPath, report.split(env.DEEPSEEK_API_KEY).join('***'));
  }
}

export function stagePort(state, env = process.env) {
  const tracked = output('git', ['diff', '--name-only', '-z', 'HEAD', '--']).split('\0').filter(Boolean);
  assertPortPaths(tracked, state.portDirectory);
  const candidates = [...tracked, ...declaredSourceFiles(state, env)];
  for (const required of ['NPMBUILD', 'test.mjs']) {
    if (!candidates.includes(`${state.portDirectory}/${required}`)) {
      throw new Error(`AI did not declare the required ${required}`);
    }
  }
  assertPortPaths(changedPaths(), state.portDirectory);
  run('git', ['add', '-A', '--', ...candidates]);
  run('git', ['clean', '-fdx', '--', state.portDirectory]);
  const staged = output('git', ['diff', '--cached', '--name-only', 'HEAD', '--']).split('\n').filter(Boolean);
  assertPortPaths(staged, state.portDirectory);
  run('git', ['diff', '--cached', '--check', 'HEAD', '--']);
}

function verify(env = process.env) {
  const state = loadState(env);
  if (output('git', ['rev-parse', 'HEAD']) !== state.headSha) {
    throw new Error('AI changed the checked-out commit instead of leaving working-tree changes');
  }
  stagePort(state, env);
  const tree = output('git', ['write-tree']);
  const current = JSON.parse(output('cli/npm-ports', ['info', state.portDirectory, '--json']));
  assertPortIdentity(state.port, current);
  try {
    run('docker', [
      ...dockerArguments(state, env),
      image, 'sh', '-lc', 'export PATH="/workspace/cli:$PATH"\nnpm-ports lint "$1" && npm-ports package "$1" && npm-ports pack "$1" --no-build && npm-ports test "$1" --no-build', 'sh', state.portDirectory,
    ]);
  } finally {
    restoreOwnership(env);
    run('git', ['clean', '-fdx', '--', state.portDirectory]);
  }
  if (output('git', ['rev-parse', 'HEAD']) !== state.headSha) {
    throw new Error('Independent verification changed the checked-out commit');
  }
  if (output('git', ['diff', '--name-only'])) {
    throw new Error('Independent verification modified tracked files after the port was staged');
  }
  if (output('git', ['write-tree']) !== tree) {
    throw new Error('Independent verification changed the staged source tree');
  }
  const patch = `${reportDirectory(env)}/port.patch`;
  rmSync(patch, { force: true });
  assertPortPaths(output('git', ['diff', '--cached', '--name-only', 'HEAD', '--']).split('\n').filter(Boolean), state.portDirectory);
  run('git', ['diff', '--cached', '--binary', '--full-index', `--output=${patch}`, 'HEAD', '--', state.portDirectory]);
  writeFile(statePath(env), `${JSON.stringify({ ...state, verified: true, tree, patch }, null, 2)}\n`);
}

function publish(env = process.env) {
  const state = loadState(env);
  if (!state.verified || !state.tree || !existsSync(state.patch)) throw new Error('Refusing to push an unverified port');
  if (openPortPrs(state).length > 0) throw new Error('An open PR appeared while AI was running; refusing to create a competing PR');
  const clone = `${dirname(statePath(env))}/ai-port-publish`;
  rmSync(clone, { recursive: true, force: true });
  run('gh', ['auth', 'setup-git']);
  run('git', [
    'clone', '--depth', '1', '--branch', state.base,
    `https://github.com/${state.repository}.git`, clone,
  ]);
  if (output('git', ['-C', clone, 'rev-parse', 'HEAD']) !== state.headSha) {
    throw new Error('The base branch changed while AI was running; no port was pushed');
  }
  run('git', ['-C', clone, 'apply', '--index', '--whitespace=error-all', state.patch]);
  assertPortPaths(output('git', ['-C', clone, 'diff', '--cached', '--name-only', 'HEAD', '--']).split('\n').filter(Boolean), state.portDirectory);
  if (output('git', ['-C', clone, 'write-tree']) !== state.tree) {
    throw new Error('The fresh clone does not match the verified source tree');
  }
  run('git', [
    '-C', clone,
    '-c', 'user.name=ohos-npm-ports-automation[bot]',
    '-c', 'user.email=351004333+ohos-npm-ports-automation[bot]@users.noreply.github.com',
    'commit', '-m', state.title,
  ]);
  run('git', ['-C', clone, 'push', 'origin', `HEAD:refs/heads/${state.branch}`]);
  if (openPortPrs(state).length > 0) throw new Error('An open PR appeared during publishing; refusing to create a competing PR');
  const body = `## 变更说明\n\n新增 \`${state.port.upstream}@${state.port.version}\` 的 OpenHarmony 移植配方和安装后功能测试。\n\n${reportBody(state, env)}\n\n## 检查项\n\n- [x] 改动聚焦于一个主题，没有混入无关修改\n- [x] 已为行为变化补充或更新测试和文档（如涉及）\n- [x] 未修改作者和许可证信息\n\n## PR 类型\n\n- [x] 新增 port\n\nThis PR was created by ohos-npm-ports-automation[bot].\n\n[查看 AI 移植流水线](${state.runUrl})`;
  const url = output('gh', [
    'pr', 'create', '--repo', state.repository, '--base', state.base,
    '--head', state.branch, '--title', state.title, '--body', body,
  ]);
  writeFile(statePath(env), `${JSON.stringify({ ...state, prUrl: url }, null, 2)}\n`);
  appendFileSync(env.GITHUB_STEP_SUMMARY, `## AI 移植完成\n\n已创建 PR：${url}\n`);
  console.log(`Verified port PR created: ${url}`);
}

export function finalize(env = process.env) {
  const reports = reportDirectory(env);
  const state = existsSync(statePath(env)) ? loadState(env) : null;
  const error = readIfPresent(`${reports}/error.txt`);
  const report = readIfPresent(`${reports}/report.md`);
  const target = state ? `目标：${state.port.upstream}@${state.port.version}\n\n` : '';
  const detail = [error && `错误：${error}`, report].filter(Boolean).join('\n\n');
  appendFileSync(env.GITHUB_STEP_SUMMARY, clip(`## AI 移植未完成\n\n${target}[查看流水线日志](${runUrl(env)})\n\n${detail || '请根据流水线日志定位失败原因。未创建 PR。'}`));
}

const commands = { prepare, port: portWithAI, verify, publish, finalize };

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    const command = commands[process.argv[2]];
    if (!command) throw new Error(`Usage: node .github/scripts/ai-port.mjs <${Object.keys(commands).join('|')}>`);
    await command();
  } catch (error) {
    console.error(`::error::${error.message}`);
    if (process.env.AI_PORT_REPORT_DIR) {
      try { writeFile(`${reportDirectory()}/error.txt`, `${error.message}\n`); } catch { }
    }
    process.exitCode = 1;
  }
}
