import { readFileSync, writeFileSync } from 'node:fs';

function align4(value) {
  return (value + 3) & ~3;
}

function findSeaBlob(image) {
  if (image.length < 64 || image.readUInt32BE(0) !== 0x7f454c46 || image[4] !== 2 || image[5] !== 1) {
    throw new Error('upstream executable must be a 64-bit little-endian ELF file');
  }
  const programHeaderOffset = Number(image.readBigUInt64LE(32));
  const programHeaderSize = image.readUInt16LE(54);
  const programHeaderCount = image.readUInt16LE(56);
  if (programHeaderSize !== 56) {
    throw new Error(`unexpected ELF program header size: ${programHeaderSize}`);
  }
  for (let index = 0; index < programHeaderCount; index += 1) {
    const header = programHeaderOffset + index * programHeaderSize;
    if (image.readUInt32LE(header) !== 4) continue;
    const offset = Number(image.readBigUInt64LE(header + 8));
    const size = Number(image.readBigUInt64LE(header + 32));
    const end = offset + size;
    let position = offset;
    while (position + 12 <= end) {
      const nameSize = image.readUInt32LE(position);
      const descSize = image.readUInt32LE(position + 4);
      const nameStart = position + 12;
      const descStart = nameStart + align4(nameSize);
      const next = descStart + align4(descSize);
      if (next > end || descStart + descSize > end) break;
      const name = image.subarray(nameStart, nameStart + nameSize).toString('utf8').replace(/\0+$/, '');
      if (name === 'NODE_SEA_BLOB') {
        return image.subarray(descStart, descStart + descSize);
      }
      position = next;
    }
  }
  throw new Error('upstream executable does not contain a NODE_SEA_BLOB note');
}

export function extractSeaMain(executablePath) {
  const blob = findSeaBlob(readFileSync(executablePath));
  if (blob.length < 18 || blob.readUInt32LE(0) !== 0x0143da20) {
    throw new Error('upstream SEA blob has an invalid header');
  }
  if (blob[9] !== 1) {
    throw new Error(`upstream SEA main format must be ESM, got ${blob[9]}`);
  }
  let position = 10;
  const codePathLength = Number(blob.readBigUInt64LE(position));
  position += 8;
  const codePath = blob.subarray(position, position + codePathLength).toString('utf8');
  position += codePathLength;
  const sourceLength = Number(blob.readBigUInt64LE(position));
  position += 8;
  if (position + sourceLength > blob.length) {
    throw new Error('upstream SEA main script exceeds the blob bounds');
  }
  const source = blob.subarray(position, position + sourceLength);
  if (!source.subarray(0, 20).equals(Buffer.from('#!/usr/bin/env node\n'))) {
    throw new Error('upstream SEA main script has an unexpected prefix');
  }
  return { source, codePath };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [executablePath, outputPath] = process.argv.slice(2);
  if (!executablePath || !outputPath) {
    console.error('usage: extract-sea-main.mjs <upstream-styal> <output-main.mjs>');
    process.exit(2);
  }
  const { source, codePath } = extractSeaMain(executablePath);
  writeFileSync(outputPath, source);
  console.log(`Extracted ${source.length} bytes of SEA main from ${codePath}`);
}
