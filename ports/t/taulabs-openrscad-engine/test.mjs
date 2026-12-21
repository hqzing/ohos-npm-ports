import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = "@taulabs/openrscad-engine";
const portPackage = "@ohos-npm-ports/taulabs-openrscad-engine";
const slotAlias = "@taulabs/openrscad-engine-openharmony-arm64";
const slotPackage = "@ohos-npm-ports/taulabs-openrscad-engine-openharmony-arm64";
const nativeBinary = "openrscad.openharmony-arm64.node";
const upstreamPlatforms = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64-gnu",
  "linux-arm64-gnu",
  "win32-x64-msvc",
];

function assertAarch64Elf(path) {
  const header = readFileSync(path).subarray(0, 20);
  assert.equal(header.length, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, "binding must be a 64-bit ELF");
  assert.equal(header[5], 1, "binding must be little-endian");
  assert.equal(header.readUInt16LE(18), 183, "binding must target AArch64");
}

function parseGlbJson(bytes) {
  assert.equal(Buffer.from(bytes.subarray(0, 4)).toString(), "glTF");
  const length = new DataView(bytes.buffer, bytes.byteOffset + 12, 4).getUint32(0, true);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length)));
}

function cubeStl() {
  const vertices = [
    [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
    [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
  ];
  const faces = [
    [0, 3, 2], [0, 2, 1], [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4], [2, 3, 7], [2, 7, 6],
    [1, 2, 6], [1, 6, 5], [3, 0, 4], [3, 4, 7],
  ];
  let source = "solid cube\n";
  for (const [a, b, c] of faces) {
    source += "facet normal 0 0 0\nouter loop\n";
    for (const index of [a, b, c]) source += `vertex ${vertices[index].join(" ")}\n`;
    source += "endloop\nendfacet\n";
  }
  return `${source}endsolid cube\n`;
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  run,
}) {
  const finalVersion = `${version}-${revision}`;
  const packageDir = join(projectDir, "node_modules", ...upstream.split("/"));
  const pkg = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  assert.equal(pkg.name, mode === "overrides" ? portPackage : upstream);
  assert.equal(pkg.version, mode === "overrides" ? finalVersion : version);

  if (mode === "overrides") {
    assert.deepEqual(pkg.scripts, undefined, "development scripts must be removed");
    assert.deepEqual(pkg.publishConfig, { access: "public" }, "provenance must be disabled for local publishing");
    assert.equal(pkg.optionalDependencies[slotAlias], `npm:${slotPackage}@${finalVersion}`);
    for (const platform of upstreamPlatforms) {
      const name = `@taulabs/openrscad-engine-${platform}`;
      assert.equal(pkg.optionalDependencies[name], version, `optionalDependencies["${name}"] must stay ${version}`);
    }
    assert.ok(pkg.files.includes("dist"));
    assert.ok(pkg.files.includes("pkg/node"));
    assert.ok(pkg.files.includes("pkg/web"));
    assert.equal(existsSync(join(packageDir, "dist", "native", nativeBinary)), false);
  }

  const slotPath = join(projectDir, "node_modules", ...slotAlias.split("/"));
  if (process.platform === "openharmony" && mode === "overrides") {
    assert.ok(existsSync(join(slotPath, "package.json")), "OpenHarmony slot package must be installed");
    const slotPkg = JSON.parse(readFileSync(join(slotPath, "package.json"), "utf8"));
    assert.equal(slotPkg.name, slotPackage);
    assert.equal(slotPkg.version, finalVersion);
    assert.deepEqual(slotPkg.os, ["openharmony"]);
    assert.deepEqual(slotPkg.cpu, ["arm64"]);
    assert.equal(slotPkg.main, nativeBinary);
    assert.ok(slotPkg.files.includes(nativeBinary));
    const binaryPath = join(slotPath, nativeBinary);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0);
    assert.equal(stat.mode & 0o111, 0);
    assertAarch64Elf(binaryPath);
    const rawBinding = requirePackage(slotAlias);
    assert.equal(typeof rawBinding.render_with_files, "function");
    assert.equal(typeof rawBinding.export_3d, "function");
    assert.equal(rawBinding.version(), version);
  } else if (process.platform !== "openharmony") {
    assert.equal(existsSync(slotPath), false, "the OpenHarmony slot must not install on desktop platforms");
  }

  const esm = await import(pathToFileURL(join(packageDir, "dist", "node.js")).href);
  assert.equal(esm.backend, "native", `expected the native binding, got ${esm.backend}: ${String(esm.backendCause)}`);
  await esm.ensureReady();
  assert.equal(await esm.version(), version);

  const probe = `
    import assert from "node:assert/strict";
    import * as engine from ${JSON.stringify(upstream)};
    assert.equal(typeof engine.render, "function");
    assert.equal(engine.backend, "native");
    const result = await engine.render("cube(1);");
    assert.equal(result.ok, true, result.error);
    console.log(JSON.stringify({ triangleCount: result.triangleCount, volume: result.volume }));
  `;
  const probeRun = run(process.execPath, ["--input-type=module", "--eval", probe], {
    cwd: projectDir,
    capture: true,
  });
  assert.deepEqual(JSON.parse(probeRun.stdout.trim()), { triangleCount: 12, volume: 1 });

  const raw = requirePackage(upstream);
  const rawResult = raw.render_with_files("cube(2);", [], [], [], [], [], [], []);
  try {
    assert.equal(rawResult.ok, true, rawResult.error);
    assert.equal(rawResult.triangle_count, 12);
  } finally {
    rawResult.free();
  }
  assert.equal(raw.version(), version);
  const rawNode = requirePackage(`${upstream}/node`);
  assert.equal(typeof rawNode.render_with_files, "function");

  const core = await importPackage(`${upstream}/core`);
  assert.equal(typeof core.makeApi, "function");
  const web = await importPackage(`${upstream}/web`);
  assert.equal(typeof web.default, "function");
  await web.default({ module_or_path: readFileSync(join(packageDir, "pkg", "web", "openrscad_bg.wasm")) });
  const webResult = web.render_with_files("cube(1);", [], [], [], [], [], [], []);
  try {
    assert.equal(webResult.ok, true, webResult.error);
    assert.equal(webResult.triangle_count, 12);
  } finally {
    webResult.free();
  }

  const cube = await esm.render("cube(2);");
  assert.equal(cube.ok, true, cube.error);
  assert.equal(cube.triangleCount, 12);
  assert.equal(cube.vertexCount, 8);
  assert.equal(cube.volume, 8);
  assert.equal(cube.area, 24);
  assert.equal(cube.is2d, false);
  assert.deepEqual(cube.diagnostics, []);
  assert.ok(cube.positions instanceof Float32Array && cube.normals instanceof Float32Array);
  assert.equal(cube.positions.length, 108);
  assert.equal(cube.normals.length, 108);
  assert.equal(typeof cube.preview.groups, "string");
  assert.equal(typeof cube.provenance.groups, "string");

  const invalid = await esm.render("cube(");
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /parse error/i);
  assert.ok(invalid.diagnostics.some((entry) => entry.severity === "error"));

  const custom = await esm.render("width = 10; cube([width, 10, 10]);", { params: { width: 20 } });
  assert.equal(custom.ok, true, custom.error);
  assert.equal(custom.volume, 2000);

  const included = await esm.render("include <lib.scad>\nbox();", {
    files: { "lib.scad": "module box() { cube(2); }" },
  });
  assert.equal(included.ok, true, included.error);
  assert.equal(included.triangleCount, 12);
  assert.equal(included.volume, 8);

  const imported = await esm.render('import("cube.stl");', {
    binaryFiles: { "cube.stl": new TextEncoder().encode(cubeStl()) },
  });
  assert.equal(imported.ok, true, imported.error);
  assert.equal(imported.triangleCount, 12);
  assert.equal(imported.volume, 1);

  const schema = JSON.parse(
    await esm.parameters("width = 10; // [1:20]\nheight = 20;\ncube([width, height, 1]);"),
  );
  assert.deepEqual(schema.params.map((entry) => entry.name), ["width", "height"]);
  assert.equal(schema.params[0].type, "number");
  assert.equal(schema.params[0].control.kind, "slider");
  assert.equal(schema.params[0].control.min, 1);
  assert.equal(schema.params[0].control.max, 20);
  assert.equal(schema.params[1].control.kind, "number");

  const svg = await esm.exportShape2D("square(2);", "svg");
  assert.match(svg, /^<\?xml/);
  assert.ok(svg.includes("<svg "));
  const dxf = await esm.exportShape2D("square(2);", "dxf");
  assert.ok(dxf.includes("SECTION"));
  assert.ok(dxf.includes("LWPOLYLINE"));

  const formats = ["stl", "off", "obj", "3mf", "amf", "glb"];
  const formatMagic = { off: "OFF", "3mf": "PK", amf: "<?xml", glb: "glTF" };
  for (const format of formats) {
    const output = await esm.exportShape3D("cube(1);", format);
    assert.equal(output.ok, true, `${format}: ${output.error}`);
    assert.equal(output.format, format);
    assert.equal(output.triangleCount, 12);
    assert.ok(output.bytes instanceof Uint8Array && output.bytes.length > 0);
    if (formatMagic[format]) {
      assert.equal(Buffer.from(output.bytes.subarray(0, formatMagic[format].length)).toString(), formatMagic[format]);
    }
    if (format === "stl") assert.equal(output.bytes.length, 84 + 12 * 50);
    if (format === "obj") assert.ok(Buffer.from(output.bytes).toString().includes("v "));
  }

  const source = 'color("red") { cube(1); translate([0,0,2]) cube(1); }';
  const plain = await esm.exportShape3D(source, "glb");
  assert.equal(plain.ok, true, plain.error);
  const plainJson = parseGlbJson(plain.bytes);
  assert.deepEqual(plainJson.nodes.map((node) => node.name), ["#FF0000FF Shape 1", "#FF0000FF Shape 2"]);
  assert.ok(plainJson.meshes.every((mesh) => mesh.primitives.length === 1));
  const edged = await esm.exportShape3D(source, "glb", { includeEdges: true });
  assert.equal(edged.ok, true, edged.error);
  const edgedJson = parseGlbJson(edged.bytes);
  assert.ok(edgedJson.meshes.every((mesh) => mesh.primitives.length === 2));

  const moduleSource = `
    module lower_frame() { cube([2, 2, 1]); }
    module roof_frame() { translate([0, 0, 1]) cube([2, 2, 1]); }
    module assembly() { lower_frame(); roof_frame(); }
    assembly();
  `;
  const hierarchy = await esm.exportShape3D(moduleSource, "glb");
  assert.equal(hierarchy.ok, true, hierarchy.error);
  const hierarchyJson = parseGlbJson(hierarchy.bytes);
  assert.deepEqual(hierarchyJson.scenes[0].nodes, [0]);
  assert.deepEqual(hierarchyJson.nodes.map((node) => node.name), ["Assembly", "Lower Frame", "Roof Frame"]);
  assert.deepEqual(hierarchyJson.nodes[0].children, [1, 2]);
  assert.equal(hierarchyJson.nodes[2].extras.openrscad.moduleName, "roof_frame");

  const previewSource = "if ($preview) cube(1); else cube(2);";
  const rendered = await esm.renderToGlb(previewSource, { params: { $preview: false } });
  const exported = await esm.exportShape3D(previewSource, "glb", { params: { $preview: true } });
  assert.equal(rendered.ok, true, rendered.error);
  assert.equal(exported.ok, true, exported.error);
  assert.equal(rendered.volume, 1);
  assert.equal(exported.volume, 8);

  await esm.clearCache();
  const emptyStats = await esm.cacheStats();
  assert.equal(emptyStats.entries, 0);
  assert.equal(emptyStats.bytes, 0);
  assert.equal(emptyStats.engineVersion, version);
  assert.equal(emptyStats.kernelId, "manifold-rust");
  assert.equal(emptyStats.formatVersion, 1);
  const cached = await esm.renderToGlb("cube(1);");
  assert.equal(cached.ok, true, cached.error);
  const keys = await esm.cacheKeys();
  assert.ok(keys.length > 0);
  const stats = await esm.cacheStats();
  assert.equal(stats.entries, keys.length);
  assert.ok(stats.bytes > 0);
  const blob = await esm.exportCache();
  assert.ok(blob instanceof Uint8Array && blob.length > 0);
  await esm.clearCache();
  assert.equal((await esm.cacheStats()).entries, 0);
  const report = await esm.importCache(blob);
  assert.equal(report.imported, keys.length);
  assert.equal(report.skipped, 0);
  assert.equal(report.entries, keys.length);
  assert.equal((await esm.cacheKeys()).length, keys.length);
  await assert.rejects(() => esm.importCache(new TextEncoder().encode("not a cache blob")));

  const text = await esm.render('text("A");');
  assert.equal(text.ok, true, text.error);
  assert.ok(text.triangleCount > 0);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      backend: esm.backend,
      engineVersion: await esm.version(),
      cube: { triangles: cube.triangleCount, vertices: cube.vertexCount, volume: cube.volume, area: cube.area },
      invalid: { ok: invalid.ok, severity: invalid.diagnostics[0]?.severity ?? null },
      customVolume: custom.volume,
      include: { triangles: included.triangleCount, volume: included.volume },
      importedStl: { triangles: imported.triangleCount, volume: imported.volume },
      schema: schema.params.map((entry) => ({ name: entry.name, type: entry.type, kind: entry.control.kind })),
      formats: formats.map((format) => ({ format, ok: true })),
      glbNodes: plainJson.nodes.map((node) => node.name),
      glbEdgePrimitives: edgedJson.meshes.map((mesh) => mesh.primitives.length),
      moduleNames: hierarchyJson.nodes.map((node) => node.name),
      previewVolumes: [rendered.volume, exported.volume],
      cache: { keys: keys.length, imported: report.imported, entries: report.entries },
      textTriangles: text.triangleCount > 0,
    },
    assets: [],
  };
}
