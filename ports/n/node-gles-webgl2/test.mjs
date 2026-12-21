// @test-platforms: openharmony
// @test-platform-reason: This port ships a prebuilt OpenHarmony AArch64 binding with bundled surfaceless Mesa GLES libraries; the upstream desktop ANGLE packages and install path remain unchanged.
import assert from 'node:assert/strict';
import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = 'node-gles-webgl2';
const portPackage = '@ohos-npm-ports/node-gles-webgl2';

function assertElf64Aarch64(path) {
  const stat = lstatSync(path);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, `${path} must be a regular non-empty file`);
  const header = Buffer.alloc(20);
  const fd = openSync(path, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.ok(header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), `${path} must be an ELF file`);
  assert.equal(header[4], 2, `${path} must be 64-bit`);
  assert.equal(header[5], 1, `${path} must be little-endian`);
  assert.equal(header.readUInt16LE(16), 3, `${path} must be an ELF shared object`);
  assert.equal(header.readUInt16LE(18), 183, `${path} must target AArch64`);
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  assert.notEqual(shader, null);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  assert.equal(gl.getShaderParameter(shader, gl.COMPILE_STATUS), true, gl.getShaderInfoLog(shader));
  return shader;
}

function createProgram(gl, vertexSource, fragmentSource) {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  assert.notEqual(program, null);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  assert.equal(gl.getProgramParameter(program, gl.LINK_STATUS), true, gl.getProgramInfoLog(program));
  return { program, shaders: [vertex, fragment] };
}

function readPixel(gl, x, y) {
  const pixel = new Uint8Array(4);
  gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  return Array.from(pixel);
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const root = dirname(resolvePackage(`${upstream}/package.json`));
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const addonPath = join(root, 'build', 'Release', 'nodejs_gl_binding.node');
  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'gypfile must be disabled for the prebuilt OpenHarmony bundle');
    assert.equal(pkg.scripts?.install, 'node scripts/install.js');
    assert.ok(pkg.files.includes('build/Release'), 'published files must include build/Release');
    assert.ok(pkg.files.includes('MESA_LICENSE.txt'), 'published files must include the Mesa license');
    const releaseDir = join(root, 'build', 'Release');
    for (const name of ['nodejs_gl_binding.node', 'libEGL.so', 'libGLESv2.so', 'libdrm.so.2']) {
      assertElf64Aarch64(join(releaseDir, name));
    }
    assert.match(readFileSync(join(root, 'scripts', 'install.js'), 'utf8'), /libgallium/);
    const galliumFiles = readdirSync(releaseDir).filter((file) => /^libgallium-.*\.so$/.test(file));
    assert.equal(galliumFiles.length, 1, 'expected one bundled libgallium shared object');
    assertElf64Aarch64(join(releaseDir, galliumFiles[0]));
  }

  const nodeGles = requirePackage(upstream);
  assert.equal(typeof nodeGles.createWebGLRenderingContext, 'function');

  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedNative = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(loadedNative.includes(realpathSync(addonPath)), `loader did not select ${addonPath}: ${loadedNative.join(', ')}`);
  }

  const gl = nodeGles.createWebGLRenderingContext({
    width: 32,
    height: 24,
    majorVersion: 3,
    minorVersion: 0,
  });
  let renderer;
  let vendor;
  try {
    assert.match(gl.getParameter(gl.VERSION), /^OpenGL ES 3\./);
    renderer = gl.getParameter(gl.RENDERER);
    vendor = gl.getParameter(gl.VENDOR);
    assert.equal(typeof renderer, 'string');
    assert.equal(typeof vendor, 'string');
    assert.ok(renderer.length > 0 && vendor.length > 0);
    if (mode === 'overrides') {
      assert.match(renderer, /softpipe/i, `expected bundled Mesa softpipe renderer, got ${renderer}`);
      assert.match(vendor, /Mesa/i, `expected bundled Mesa vendor, got ${vendor}`);
    }
    assert.equal(gl.getError(), gl.NO_ERROR);

    const extensions = gl.getSupportedExtensions();
    for (const name of ['WEBGL_debug_renderer_info', 'WEBGL_lose_context', 'EXT_color_buffer_float']) {
      assert.ok(extensions.includes(name), `missing extension ${name}`);
    }
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    assert.notEqual(debugInfo, null);
    assert.equal(typeof gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL), 'string');

    // Clear and read back the drawing buffer.
    gl.viewport(0, 0, 32, 24);
    gl.clearColor(0.25, 0.5, 0.75, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    assert.deepEqual(readPixel(gl, 0, 0), [64, 128, 191, 255]);

    // Compile, link, draw a full-viewport WebGL2 shader, and read back GL output.
    const { program, shaders } = createProgram(gl, `#version 300 es
in vec2 a_position;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`, `#version 300 es
precision highp float;
out vec4 out_color;
void main() {
  out_color = vec4(0.0, 1.0, 0.0, 1.0);
}
`);
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, 'a_position');
    assert.ok(position >= 0);
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(program);
    gl.clearColor(1.0, 0.0, 0.0, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    assert.deepEqual(readPixel(gl, 16, 12), [0, 255, 0, 255]);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.deleteBuffer(buffer);
    gl.deleteVertexArray(vao);
    gl.deleteProgram(program);
    for (const shader of shaders) gl.deleteShader(shader);
    assert.equal(gl.getError(), gl.NO_ERROR);

    // Render to a WebGL2 framebuffer-backed texture and read it back.
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 8, 8);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    assert.equal(gl.checkFramebufferStatus(gl.FRAMEBUFFER), gl.FRAMEBUFFER_COMPLETE);
    gl.viewport(0, 0, 8, 8);
    gl.clearColor(1.0, 0.5, 0.0, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    assert.deepEqual(readPixel(gl, 4, 4), [255, 128, 0, 255]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
    assert.equal(gl.getError(), gl.NO_ERROR);

    // WebGL context lifecycle helpers.
    const lifecycle = nodeGles.createWebGLRenderingContext({ width: 8, height: 8 });
    const loseContext = lifecycle.getExtension('WEBGL_lose_context');
    assert.notEqual(loseContext, null);
    loseContext.loseContext();
    assert.equal(lifecycle.isContextLost(), true);
    assert.doesNotThrow(() => lifecycle.destroy());
  } finally {
    gl.destroy();
  }
  assert.equal(gl.isContextLost(), true);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      renderer,
      webgl2: true,
      shaderDraw: true,
      framebufferTexture: true,
      lifecycle: true,
    },
    assets: [],
  };
}
