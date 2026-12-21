import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { basename, join } from 'node:path';

const packageDir = process.argv[2];
if (!packageDir) throw new Error('usage: compile-typescript.mjs <package-dir>');

const sourceDir = join(packageDir, 'src');
const outputDir = join(packageDir, 'dist');
const inputs = readdirSync(sourceDir).filter((file) => file.endsWith('.ts')).sort();
if (inputs.length === 0) throw new Error('no TypeScript sources found');

rmSync(outputDir, { recursive: true, force: true });
mkdirSync(outputDir, { recursive: true });
for (const file of inputs) {
  const source = readFileSync(join(sourceDir, file), 'utf8');
  let output = stripTypeScriptTypes(source, { mode: 'strip', sourceUrl: file });
  output = output.replace(/(["'])(\.{1,2}\/[^"']+)\.ts\1/g, '$1$2.js$1');
  output = output
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n');
  if (!output.endsWith('\n')) output += '\n';
  if (/\bfrom\s+["']\.{1,2}\/[^"']+\.ts["']/.test(output)) {
    throw new Error(`unrewritten TypeScript import in ${file}`);
  }
  writeFileSync(join(outputDir, `${basename(file, '.ts')}.js`), output);
}
