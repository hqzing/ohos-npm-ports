'use strict';

var fs = require('fs');
var os = require('os');
var path = require('path');
var Module = require('module');
var test = require('tap').test;

test('loader falls back to node-pre-gyp when no bundled prebuild matches', function(t) {
  var packageRoot = path.resolve(__dirname, '..');
  var abi = process.versions.modules;
  var platformDir = path.join(packageRoot, 'prebuilds', process.platform + '-' + process.arch);
  var bundled = {
    murmurhash: path.join(platformDir, 'murmurhash.abi' + abi + '.node'),
    murmurhashincremental: path.join(platformDir, 'murmurhashincremental.abi' + abi + '.node')
  };
  var temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'murmurhash-native-fallback-'));
  var fallbackDir = path.join(temporary, 'Release');
  fs.mkdirSync(fallbackDir);
  fs.copyFileSync(bundled.murmurhash, path.join(fallbackDir, 'murmurhash.node'));
  fs.copyFileSync(bundled.murmurhashincremental, path.join(fallbackDir, 'murmurhashincremental.node'));

  var realExistsSync = fs.existsSync;
  var realLoad = Module._load;
  var indexPath = require.resolve('../index.js');
  var incrementalPath = require.resolve('../incremental.js');
  delete require.cache[indexPath];
  delete require.cache[incrementalPath];
  fs.existsSync = function(file) {
    if (String(file).indexOf(platformDir + path.sep) === 0) return false;
    return realExistsSync.apply(fs, arguments);
  };
  Module._load = function(request) {
    if (request === '@mapbox/node-pre-gyp') {
      return {
        find: function(packageJson) {
          t.equal(packageJson, path.join(packageRoot, 'package.json'));
          return path.join(fallbackDir, 'murmurhash.node');
        }
      };
    }
    return realLoad.apply(Module, arguments);
  };

  try {
    var root = require('../index.js');
    var incremental = require('../incremental.js');
    t.equal(typeof root.murmurHash, 'function');
    t.equal(root.murmurHash('hash me!'), 2061152078);
    t.equal(typeof incremental.MurmurHash, 'function');
    t.equal(new incremental.MurmurHash().update('hash me!').digest('hex'), '7adaaf4e');
  } finally {
    Module._load = realLoad;
    fs.existsSync = realExistsSync;
    delete require.cache[indexPath];
    delete require.cache[incrementalPath];
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  t.end();
});
