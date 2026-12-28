import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function createBumpBatches(ports, batchSize = 200) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 256) throw new Error('Batch size must be between 1 and 256');
  return Array.from({ length: Math.ceil(ports.length / batchSize) }, (_, index) => ({
    ports: ports.slice(index * batchSize, (index + 1) * batchSize),
  }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const selected = process.argv[2] ?? '';
  const ports = selected ? [selected] : readFileSync(0, 'utf8').split('\n').filter(Boolean);
  process.stdout.write(JSON.stringify(createBumpBatches(ports)));
}
