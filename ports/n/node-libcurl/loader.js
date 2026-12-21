'use strict';
const fs = require('node:fs');
const path = require('node:path');

function candidateDirectories() {
  const { platform, arch } = process;
  if (platform === 'openharmony') return [`openharmony-${arch}`];
  if (platform === 'linux') {
    const report = typeof process.report?.getReport === 'function' ? process.report.getReport() : null;
    const libc = report?.header?.glibcVersionRuntime ? 'glibc' : 'musl';
    return [`linux-${arch}-${libc}`, `linux-${arch}-glibc`];
  }
  if (platform === 'darwin' || platform === 'win32') return [`${platform}-${arch}`];
  return [];
}

const bindingRoot = path.join(__dirname, 'binding');
for (const directory of candidateDirectories()) {
  const file = path.join(bindingRoot, directory, 'node_libcurl.node');
  if (fs.existsSync(file)) {
    module.exports = require(file);
    return;
  }
}
const fallback = path.join(bindingRoot, 'node_libcurl.node');
if (fs.existsSync(fallback)) {
  module.exports = require(fallback);
} else {
  throw new Error(
    `No prebuilt node-libcurl addon for ${process.platform}-${process.arch} in ${bindingRoot}; searched: ${candidateDirectories().join(', ')}`,
  );
}
