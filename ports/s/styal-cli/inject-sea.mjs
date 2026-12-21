import { chmodSync, readFileSync, writeFileSync } from 'node:fs';

function align(value, alignment) {
  return Math.ceil(value / alignment) * alignment;
}

export function injectSea({ template, blob: blobPath, output, fuseFlip = true }) {
  const image = readFileSync(template);
  const blob = readFileSync(blobPath);
  if (image.readUInt32BE(0) !== 0x7f454c46 || image[4] !== 2 || image[5] !== 1) {
    throw new Error('template must be a 64-bit little-endian ELF file');
  }
  const programHeaderOffset = Number(image.readBigUInt64LE(32));
  const programHeaderSize = image.readUInt16LE(54);
  const programHeaderCount = image.readUInt16LE(56);
  if (programHeaderSize !== 56) {
    throw new Error(`unexpected ELF program header size: ${programHeaderSize}`);
  }
  const entries = [];
  let noteEntry = -1;
  let phdrEntry = -1;
  for (let index = 0; index < programHeaderCount; index += 1) {
    const offset = programHeaderOffset + index * programHeaderSize;
    entries.push(Buffer.from(image.subarray(offset, offset + programHeaderSize)));
    const type = image.readUInt32LE(offset);
    if (type === 4) noteEntry = index;
    if (type === 6) phdrEntry = index;
  }
  if (noteEntry < 0 || phdrEntry < 0) {
    throw new Error('template ELF lacks a note or program-header segment');
  }

  const noteName = Buffer.from('NODE_SEA_BLOB\0');
  const paddedName = Buffer.concat([noteName, Buffer.alloc((4 - (noteName.length % 4)) % 4)]);
  const note = Buffer.alloc(12 + paddedName.length + blob.length);
  note.writeUInt32LE(noteName.length, 0);
  note.writeUInt32LE(blob.length, 4);
  note.writeUInt32LE(0, 8);
  paddedName.copy(note, 12);
  blob.copy(note, 12 + paddedName.length);

  const oldNoteHeader = entries[noteEntry];
  const oldNoteOffset = Number(oldNoteHeader.readBigUInt64LE(8));
  const oldNoteSize = Number(oldNoteHeader.readBigUInt64LE(32));
  const oldNote = Buffer.from(image.subarray(oldNoteOffset, oldNoteOffset + oldNoteSize));

  const extraLoad = Buffer.alloc(56);
  const newProgramHeaderCount = programHeaderCount + 1;
  const newProgramHeaderSize = newProgramHeaderCount * programHeaderSize;
  const mappedBase = align(image.length, 0x10000);
  const noteOffset = mappedBase + align(newProgramHeaderSize, 8);
  const totalNoteSize = oldNote.length + note.length;
  const segmentSize = noteOffset + totalNoteSize - mappedBase;

  extraLoad.writeUInt32LE(1, 0);
  extraLoad.writeUInt32LE(4, 4);
  extraLoad.writeBigUInt64LE(BigInt(mappedBase), 8);
  extraLoad.writeBigUInt64LE(BigInt(mappedBase), 16);
  extraLoad.writeBigUInt64LE(BigInt(mappedBase), 24);
  extraLoad.writeBigUInt64LE(BigInt(segmentSize), 32);
  extraLoad.writeBigUInt64LE(BigInt(segmentSize), 40);
  extraLoad.writeBigUInt64LE(0x10000n, 48);
  entries.push(extraLoad);

  const programHeaderEntry = entries[phdrEntry];
  programHeaderEntry.writeBigUInt64LE(BigInt(mappedBase), 8);
  programHeaderEntry.writeBigUInt64LE(BigInt(mappedBase), 16);
  programHeaderEntry.writeBigUInt64LE(BigInt(mappedBase), 24);
  programHeaderEntry.writeBigUInt64LE(BigInt(newProgramHeaderSize), 32);
  programHeaderEntry.writeBigUInt64LE(BigInt(newProgramHeaderSize), 40);

  const noteHeader = entries[noteEntry];
  noteHeader.writeBigUInt64LE(BigInt(noteOffset), 8);
  noteHeader.writeBigUInt64LE(BigInt(noteOffset), 16);
  noteHeader.writeBigUInt64LE(BigInt(noteOffset), 24);
  noteHeader.writeBigUInt64LE(BigInt(totalNoteSize), 32);
  noteHeader.writeBigUInt64LE(BigInt(totalNoteSize), 40);
  noteHeader.writeBigUInt64LE(8n, 48);

  const table = Buffer.concat(entries);
  const padding = Buffer.alloc(mappedBase - image.length);
  const between = Buffer.alloc(noteOffset - mappedBase - table.length);
  const result = Buffer.concat([image, padding, table, between, oldNote, note]);
  result.writeBigUInt64LE(BigInt(mappedBase), 32);
  result.writeUInt16LE(newProgramHeaderCount, 56);

  if (fuseFlip) {
    const needle = Buffer.from('NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0');
    const index = result.indexOf(needle);
    if (index < 0 || result.indexOf(needle, index + 1) >= 0) {
      throw new Error('SEA fuse must occur exactly once');
    }
    result[index + needle.length - 1] = 0x31;
  }
  writeFileSync(output, result);
  chmodSync(output, 0o755);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [template, blob, output] = process.argv.slice(2);
  if (!template || !blob || !output) {
    console.error('usage: inject-sea.mjs <template-node> <sea-blob> <output>');
    process.exit(2);
  }
  injectSea({ template, blob, output });
}
