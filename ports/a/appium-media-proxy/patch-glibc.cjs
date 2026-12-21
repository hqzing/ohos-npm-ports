'use strict';

const { readFileSync, readdirSync, statSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const TARGET_VERSION = 'GLIBC_2.2.5';
const KNOWN_REWRITES = new Map([
  ['GLIBC_2.43', TARGET_VERSION],
]);

function versionNumber(name) {
  const match = /^GLIBC_(\d+)\.(\d+)(?:\.(\d+))?$/.exec(name);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

function compareVersion(left, right) {
  for (let index = 0; index < 3; index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

function cString(buffer, offset) {
  let end = offset;
  while (end < buffer.length && buffer[end] !== 0) end++;
  return buffer.toString('ascii', offset, end);
}

function readSections(buffer) {
  if (buffer.length < 64 || buffer.readUInt32BE(0) !== 0x7f454c46) {
    throw new Error('not an ELF file');
  }
  if (buffer[4] !== 2 || buffer[5] !== 1) {
    throw new Error('expected a 64-bit little-endian ELF');
  }
  const machine = buffer.readUInt16LE(18);
  if (machine !== 62) {
    throw new Error(`expected an x86_64 ELF, got machine ${machine}`);
  }
  const sectionOffset = Number(buffer.readBigUInt64LE(40));
  const sectionSize = buffer.readUInt16LE(58);
  const sectionCount = buffer.readUInt16LE(60);
  const stringIndex = buffer.readUInt16LE(62);
  if (!sectionOffset || !sectionCount) throw new Error('ELF has no section headers');
  const sections = [];
  for (let index = 0; index < sectionCount; index++) {
    const offset = sectionOffset + index * sectionSize;
    sections.push({
      nameOffset: buffer.readUInt32LE(offset),
      type: buffer.readUInt32LE(offset + 4),
      fileOffset: Number(buffer.readBigUInt64LE(offset + 24)),
      size: Number(buffer.readBigUInt64LE(offset + 32)),
      link: buffer.readUInt32LE(offset + 40),
      entrySize: Number(buffer.readBigUInt64LE(offset + 56)),
    });
  }
  if (stringIndex >= sections.length) throw new Error('invalid section name table');
  const names = sections[stringIndex];
  const byName = new Map();
  for (const section of sections) {
    section.name = cString(buffer, names.fileOffset + section.nameOffset);
    byName.set(section.name, section);
  }
  return byName;
}

function patchElf(file) {
  const buffer = readFileSync(file);
  const sections = readSections(buffer);
  const dynstr = sections.get('.dynstr');
  const dynsym = sections.get('.dynsym');
  const versym = sections.get('.gnu.version');
  const verneed = sections.get('.gnu.version_r');
  if (!dynstr || !dynsym || !versym || !verneed) return 0;

  const symbolsByVersion = new Map();
  if (versym.size % 2 !== 0) throw new Error(`invalid .gnu.version size in ${file}`);
  for (let offset = 0; offset < dynsym.size; offset += 24) {
    const symbolIndex = offset / 24;
    if (symbolIndex * 2 >= versym.size) break;
    const sectionIndex = buffer.readUInt16LE(dynsym.fileOffset + offset + 6);
    if (sectionIndex !== 0) continue;
    const versionIndex = buffer.readUInt16LE(versym.fileOffset + symbolIndex * 2) & 0x7fff;
    if (!versionIndex) continue;
    const name = cString(buffer, dynstr.fileOffset + buffer.readUInt32LE(dynsym.fileOffset + offset));
    let names = symbolsByVersion.get(versionIndex);
    if (!names) {
      names = [];
      symbolsByVersion.set(versionIndex, names);
    }
    names.push(name);
  }

  let cursor = 0;
  let patched = 0;
  while (cursor < verneed.size) {
    const entry = verneed.fileOffset + cursor;
    const count = buffer.readUInt16LE(entry + 2);
    const auxOffset = buffer.readUInt32LE(entry + 8);
    const next = buffer.readUInt32LE(entry + 12);
    const auxiliaries = [];
    let auxCursor = cursor + auxOffset;
    for (let index = 0; index < count; index++) {
      const aux = verneed.fileOffset + auxCursor;
      const auxNext = buffer.readUInt32LE(aux + 12);
      auxiliaries.push({
        absolute: aux,
        hash: buffer.readUInt32LE(aux),
        other: buffer.readUInt16LE(aux + 6),
        nameOffset: buffer.readUInt32LE(aux + 8),
        name: cString(buffer, dynstr.fileOffset + buffer.readUInt32LE(aux + 8)),
      });
      if (!auxNext) break;
      auxCursor += auxNext;
    }
    for (const aux of auxiliaries) {
      const rewrite = KNOWN_REWRITES.get(aux.name);
      if (!rewrite) continue;
      const oldVersion = versionNumber(aux.name);
      const newVersion = versionNumber(rewrite);
      if (!oldVersion || !newVersion || compareVersion(oldVersion, newVersion) <= 0) {
        throw new Error(`invalid GLIBC version rewrite ${aux.name} -> ${rewrite}`);
      }
      const symbols = symbolsByVersion.get(aux.other) ?? [];
      for (const symbol of symbols) {
        if (symbol !== 'atan2f') {
          throw new Error(`${file}: refusing to map ${symbol}@${aux.name} to ${rewrite}`);
        }
      }
      const existing = auxiliaries.find((candidate) => candidate.name === rewrite);
      if (!existing) {
        throw new Error(`${file}: ${rewrite} is not already required by this library`);
      }
      buffer.writeUInt32LE(existing.hash, aux.absolute);
      buffer.writeUInt32LE(existing.nameOffset, aux.absolute + 8);
      patched++;
    }
    if (!next) break;
    cursor += next;
  }
  if (patched > 0) writeFileSync(file, buffer);
  return patched;
}

function patchDirectory(directory) {
  let patched = 0;
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.node') && !/\.so(?:\.|$)/.test(name)) continue;
    const file = join(directory, name);
    if (!statSync(file).isFile()) continue;
    patched += patchElf(file);
  }
  return patched;
}

if (require.main === module) {
  const directory = process.argv[2];
  if (!directory) throw new Error('usage: patch-glibc.cjs <prebuild-directory>');
  const patched = patchDirectory(directory);
  if (patched > 0) console.log(`Patched ${patched} GLIBC version requirement(s) in ${directory}`);
}

module.exports = { patchDirectory, patchElf };
