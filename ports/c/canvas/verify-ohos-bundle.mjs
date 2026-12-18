import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const [directory] = process.argv.slice(2);
if (!directory) throw new Error('usage: verify-ohos-bundle.mjs <prebuild-directory>');

const files = readdirSync(directory)
  .filter((name) => name === 'canvas.node' || name.includes('.so'))
  .map((name) => join(directory, name));
if (files.length < 2) throw new Error('OpenHarmony prebuild must contain canvas.node and its shared libraries');

for (const file of files) {
  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  const entries = [...output.matchAll(/\((?:RPATH|RUNPATH)\).*\[(.+)\]/g)].map((match) => match[1]);
  if (entries.length !== 1 || entries[0] !== '$ORIGIN') {
    throw new Error(`${file} must have exactly the $ORIGIN runtime path, found: ${entries.join(', ') || 'none'}`);
  }
}
