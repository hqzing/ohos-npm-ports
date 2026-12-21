import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@godspeedai/domainforge';
const portPackage = '@ohos-npm-ports/godspeedai-domainforge';
const nativeBinary = 'domainforge-core.openharmony-arm64.node';

function canonicalPath(file) {
  let resolved = realpathSync.native(file);
  if (resolved.startsWith('\\\\?\\UNC\\')) {
    resolved = `\\\\${resolved.slice(8)}`;
  } else if (resolved.startsWith('\\\\?\\')) {
    resolved = resolved.slice(4);
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function makePolicy(id, name, expression, modality = 'Obligation') {
  return {
    id,
    name,
    namespace: 'test',
    version: { major: 1, minor: 0, patch: 0 },
    expression,
    modality,
    kind: 'Constraint',
    priority: 0,
    rationale: null,
    tags: [],
  };
}

function makeAuthorityConfig() {
  return JSON.stringify({
    resolver_semantics_version: '0.4',
    specificity_profile: {
      id: 'default',
      dimensions: [],
      scoring_rules: {},
      hash: '',
    },
    unknown_handling: {
      permission: { default: 'escalate' },
      prohibition: { default: 'deny' },
      obligation: { default: 'escalate' },
      override_: { default: 'not_applicable' },
    },
    fact_sources: [],
    fact_transforms: [],
    authority_packs: [],
    strict_mode: false,
    compatibility_lowering_version: '0.4',
    resolver_version: '0.1',
  });
}

function makeAuthorityRequest(operation = 'TestAction', resourceType = 'Order') {
  return JSON.stringify({
    request_id: 'req-001',
    actor: { id: 'user-1' },
    operation,
    resource: { type: resourceType },
    context: {},
    requested_at: '2026-06-07T00:00:00Z',
  });
}

function verifyNamespaceRegistry(NamespaceRegistry) {
  const base = mkdtempSync(join(tmpdir(), 'domainforge-port-'));
  try {
    const directory = join(base, 'domains', 'logistics');
    mkdirSync(directory, { recursive: true });
    const sourceFile = join(directory, 'warehouse.sea');
    writeFileSync(sourceFile, 'Entity "Warehouse"');
    const registryFile = join(base, '.sea-registry.toml');
    writeFileSync(
      registryFile,
      'version = 1\ndefault_namespace = "default"\n\n[[namespaces]]\nnamespace = "logistics"\npatterns = ["domains/logistics/**/*.sea"]\n',
    );
    const registry = NamespaceRegistry.fromFile(registryFile);
    assert.equal(registry.defaultNamespace, 'default');
    const files = registry.resolveFiles();
    assert.equal(files.length, 1);
    assert.equal(canonicalPath(files[0].path), canonicalPath(sourceFile));
    assert.equal(files[0].namespace, 'logistics');
    assert.equal(registry.namespaceFor(sourceFile), 'logistics');
    return { resolvedNamespace: files[0].namespace };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  const optional = pkg.optionalDependencies ?? {};
  assert.ok(Object.keys(optional).length > 0, 'desktop optional bindings must remain declared');
  for (const [name, range] of Object.entries(optional)) {
    assert.ok(name.startsWith(`${upstream}-`), `unexpected optional dependency ${name}`);
    assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
  }

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal(Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), false, 'prepublishOnly must be removed');
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'OpenHarmony binding is missing from the installed package');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0);
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  }

  const api = requirePackage(upstream);
  assert.equal(api.__napiBindingTarget, 'native');
  for (const name of [
    'BinaryOp',
    'Dimension',
    'Entity',
    'Expression',
    'FinalDecision',
    'Flow',
    'Graph',
    'NamespaceRegistry',
    'NormalizedExpression',
    'PolicyModality',
    'Resource',
    'ResourceInstance',
    'SemanticTruth',
    'Severity',
    'UnaryOp',
    'Unit',
    'checkFormat',
    'evaluateAuthority',
    'formatSource',
  ]) {
    assert.ok(api[name] !== undefined, `missing public export ${name}`);
  }
  const {
    BinaryOp,
    Dimension,
    Entity,
    Expression,
    FinalDecision,
    Flow,
    Graph,
    NamespaceRegistry,
    Resource,
    ResourceInstance,
    Severity,
    UnaryOp,
    Unit,
    checkFormat,
    evaluateAuthority,
    formatSource,
  } = api;

  if (
    process.platform === 'openharmony' &&
    mode === 'overrides'
  ) {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(loaded.length > 0, 'no native binding was loaded');
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`) || file === join(packageRoot, nativeBinary)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const graph = new Graph();
  const warehouse = new Entity('Warehouse', 'logistics');
  const factory = new Entity('Factory', 'manufacturing');
  const cameras = new Resource('Cameras', 'units', 'inventory');
  assert.equal(warehouse.namespace, 'logistics');
  assert.equal(factory.namespace, 'manufacturing');
  assert.equal(cameras.namespace, 'inventory');
  assert.equal(new Entity('Bare').namespace, null);
  assert.match(warehouse.id, /^[0-9a-f-]{36}$/i);
  warehouse.setAttribute('capacity', JSON.stringify(10000));
  warehouse.setAttribute('location', JSON.stringify({ lat: 40.7128, lng: -74.006 }));
  cameras.setAttribute('quantity', JSON.stringify(42));
  assert.equal(JSON.parse(warehouse.getAttribute('capacity')), 10000);
  assert.deepEqual(JSON.parse(warehouse.getAttribute('location')), { lat: 40.7128, lng: -74.006 });
  assert.equal(warehouse.getAttribute('missing'), null);
  assert.equal(JSON.parse(cameras.getAttribute('quantity')), 42);

  graph.addEntity(warehouse);
  graph.addEntity(factory);
  graph.addResource(cameras);
  const flow = new Flow(cameras.id, warehouse.id, factory.id, 1250.75);
  flow.setAttribute('priority', JSON.stringify('high'));
  graph.addFlow(flow);
  assert.equal(flow.quantity, 1250.75);
  assert.equal(JSON.parse(flow.getAttribute('priority')), 'high');
  assert.equal(graph.entityCount(), 2);
  assert.equal(graph.resourceCount(), 1);
  assert.equal(graph.flowCount(), 1);
  assert.equal(graph.hasEntity(warehouse.id), true);
  assert.equal(graph.hasResource(cameras.id), true);
  assert.equal(graph.hasFlow(flow.id), true);
  assert.equal(graph.findEntityByName('Warehouse'), warehouse.id);
  assert.equal(graph.findResourceByName('Cameras'), cameras.id);
  assert.equal(graph.getEntity(warehouse.id).name, 'Warehouse');
  assert.equal(graph.getFlow(flow.id).quantity, 1250.75);
  assert.equal(graph.flowsFrom(warehouse.id).length, 1);
  assert.equal(graph.flowsTo(factory.id).length, 1);
  assert.equal(graph.flowsTo(warehouse.id).length, 0);
  assert.equal(graph.allEntities().length, 2);
  assert.equal(graph.allResources().length, 1);
  assert.equal(graph.allFlows().length, 1);
  assert.throws(() => new Flow('not-a-uuid', warehouse.id, factory.id, 1), Error);

  const instance = new ResourceInstance(cameras.id, warehouse.id, 'inventory');
  instance.setAttribute('serial_number', JSON.stringify('CAM-12345'));
  assert.equal(instance.namespace, 'inventory');
  assert.equal(instance.resourceId, cameras.id);
  assert.equal(instance.entityId, warehouse.id);
  assert.equal(JSON.parse(instance.getAttribute('serial_number')), 'CAM-12345');

  const dslSource = `
    @namespace "accessors"
    Dimension "Length"
    Unit "m" of "Length" factor 1 base "m"
    Entity "Warehouse"
    Policy stock_positive per Constraint Obligation priority 3 as: 1 > 0
    Metric "stock_count" as: 1 @unit "items"
    Mapping "warehouse_calm" for calm { Entity "Warehouse" -> component { name: "warehouse" } }
    Projection "warehouse_kg" for kg { Entity "Warehouse" { label: "Warehouse" } }
  `;
  const parsed = Graph.parse(dslSource);
  const parsedAgain = Graph.parse(dslSource);
  assert.equal(parsed.entityCount(), 1);
  assert.equal(parsed.allPolicies().length, 1);
  assert.equal(parsed.allPolicies()[0].name, 'stock_positive');
  assert.equal(parsed.allPolicies()[0].namespace, 'accessors');
  assert.equal(parsed.allPolicies()[0].expression, '(1.0 > 0.0)');
  assert.equal(parsed.allPolicies()[0].modality, 'Obligation');
  assert.equal(parsed.allPolicies()[0].kind, 'Constraint');
  assert.equal(parsed.allMetrics().length, 1);
  assert.equal(parsed.allMetrics()[0].name, 'stock_count');
  assert.equal(parsed.allMetrics()[0].namespace, 'accessors');
  assert.equal(parsed.allMetrics()[0].expression, '1.0');
  assert.equal(parsed.allMetrics()[0].unit, 'items');
  assert.equal(parsed.allMappings().length, 1);
  assert.equal(parsed.allMappings()[0].targetFormat, 'CALM');
  assert.match(parsed.allMappings()[0].rulesJson, /"primitive_name":"Warehouse"/);
  assert.equal(parsed.allProjections().length, 1);
  assert.equal(parsed.allProjections()[0].targetFormat, 'KG');
  assert.match(parsed.allProjections()[0].overridesJson, /"label":"Warehouse"/);
  assert.equal(parsed.allDimensions().length, 1);
  assert.equal(parsed.allDimensions()[0].name, 'Length');
  assert.equal(parsed.allDimensions()[0].namespace, 'accessors');
  assert.equal(parsed.allUnits().length, 1);
  assert.equal(parsed.allUnits()[0].name, 'm');
  assert.equal(parsed.allUnits()[0].namespace, 'accessors');
  assert.equal(parsed.allUnits()[0].dimension, 'Length');
  assert.equal(parsed.allUnits()[0].baseFactor, '1');
  assert.equal(parsed.allUnits()[0].baseUnit, 'm');
  assert.deepEqual(
    parsed.allUnits().map((unit) => unit.id),
    parsedAgain.allUnits().map((unit) => unit.id),
  );

  const ast = JSON.parse(Graph.parseToAstJson('Entity "A"'));
  assert.equal(ast.declarations.length, 1);

  const sourceMap = {
    'organization.sea':
      '@namespace "organization"\nimport { Purchase } from "./finance.sea"\nentity "Case" { key id: uuid\n purchase: ref<Purchase>\n}\n',
    'finance.sea':
      '@namespace "finance"\nexport entity "Purchase" { key id: uuid }\n',
  };
  const mapped = Graph.parseSourceMap('organization.sea', JSON.stringify(sourceMap));
  const mappedAgain = Graph.parseSourceMap('organization.sea', JSON.stringify(sourceMap));
  const mappedNames = mapped
    .allEntities()
    .map((entity) => `${entity.namespace}::${entity.name}`)
    .sort();
  assert.deepEqual(mappedNames, ['finance::Purchase', 'organization::Case']);
  assert.deepEqual(
    mappedAgain.allEntities().map((entity) => entity.id).sort(),
    mapped.allEntities().map((entity) => entity.id).sort(),
  );
  assert.throws(
    () =>
      Graph.parseSourceMap(
        'organization.sea',
        JSON.stringify({ 'organization.sea': sourceMap['organization.sea'] }),
      ),
    Error,
  );
  const contractRaw = Graph.resolveApplicationContractJson(
    'organization.sea',
    JSON.stringify(sourceMap),
  );
  const contract = JSON.parse(contractRaw);
  assert.equal(contract.schema_version, 'domainforge-application-contract/v1');
  assert.match(contract.self_hash, /^sha256:/);
  assert.equal(
    Graph.resolveApplicationContractJson('organization.sea', JSON.stringify(sourceMap)),
    contractRaw,
  );

  const calmSource =
    '@namespace "s"\n Entity "Warehouse" in logistics\n Entity "Factory" in manufacturing\n Resource "Cameras" units\n Flow "Cameras" from "Warehouse" to "Factory" quantity 100\n';
  const calmGraph = Graph.parse(calmSource);
  const calmJson = calmGraph.exportCalm();
  const calmDocument = JSON.parse(calmJson);
  assert.ok(Array.isArray(calmDocument.nodes));
  assert.equal(calmDocument.nodes.length, 3);
  assert.equal(Array.isArray(calmDocument.relationships), true);
  const imported = Graph.importCalm(calmJson);
  assert.equal(imported.entityCount(), 2);
  assert.equal(imported.resourceCount(), 1);
  assert.equal(imported.flowCount(), 1);

  const formatted = formatSource('Entity   "Foo"  in    bar');
  assert.equal(formatted, 'Entity "Foo" in bar\n');
  assert.equal(checkFormat(formatted), true);
  assert.equal(checkFormat('Entity   "Foo"  in    bar'), false);
  assert.equal(formatSource(formatted), formatted);

  const policyGraph = new Graph();
  assert.equal(policyGraph.useThreeValuedLogic(), true);
  const satisfied = policyGraph.evaluatePolicy(
    JSON.stringify(
      makePolicy('00000000-0000-0000-0000-000000000001', 'AlwaysTrue', { Literal: true }),
    ),
  );
  assert.equal(satisfied.isSatisfied, true);
  assert.equal(satisfied.isSatisfiedTristate, true);
  assert.equal(satisfied.violations.length, 0);
  const violated = policyGraph.evaluatePolicy(
    JSON.stringify(
      makePolicy('00000000-0000-0000-0000-000000000002', 'AlwaysFalse', { Literal: false }, 'Prohibition'),
    ),
  );
  assert.equal(violated.isSatisfied, false);
  assert.equal(violated.isSatisfiedTristate, false);
  assert.equal(violated.violations.length, 1);
  assert.equal(violated.violations[0].name, 'AlwaysFalse');
  assert.equal(violated.violations[0].severity, Severity.Error);
  assert.match(violated.violations[0].message, /AlwaysFalse/);
  const unknown = policyGraph.evaluatePolicy(
    JSON.stringify(
      makePolicy('00000000-0000-0000-0000-000000000003', 'NullEvaluation', {
        MemberAccess: { object: 'NonExistentEntity', member: 'someAttribute' },
      }),
    ),
  );
  assert.equal(unknown.isSatisfied, false);
  assert.equal(unknown.isSatisfiedTristate, undefined);
  assert.equal(unknown.violations.length, 1);
  assert.match(unknown.violations[0].message, /UNKNOWN|NULL/);
  assert.throws(() => policyGraph.evaluatePolicy('invalid json'), Error);
  policyGraph.setEvaluationMode(false);
  assert.equal(policyGraph.useThreeValuedLogic(), false);
  const booleanMode = policyGraph.evaluatePolicy(
    JSON.stringify(
      makePolicy('00000000-0000-0000-0000-000000000004', 'BooleanTrue', { Literal: true }),
    ),
  );
  assert.equal(booleanMode.isSatisfied, true);
  assert.equal(booleanMode.isSatisfiedTristate, true);
  policyGraph.setEvaluationMode(true);
  assert.equal(policyGraph.useThreeValuedLogic(), true);

  const expression = Expression.literalBool(true);
  const normalized = expression.normalize();
  assert.equal(normalized.toStringRepr(), 'true');
  assert.match(normalized.stableHashHex(), /^0x[0-9a-f]+$/);
  assert.equal(normalized.equals(expression.normalize()), true);
  assert.equal(expression.isEquivalent(Expression.literalBool(true)), true);
  assert.equal(expression.isEquivalent(Expression.literalBool(false)), false);
  const conjunction = Expression.binary(
    BinaryOp.And,
    Expression.literalBool(true),
    Expression.literalBool(true),
  );
  assert.equal(conjunction.normalize().toStringRepr(), 'true');
  const negation = Expression.unary(UnaryOp.Not, Expression.literalBool(false));
  assert.equal(negation.normalize().toStringRepr(), 'NOT false');

  const dimension = Dimension.parse('currency');
  assert.equal(dimension.name, 'Currency');
  assert.equal(Dimension.parse('Currency').name, dimension.name);
  const unit = new Unit('USD', 'US Dollar', 'Currency', 1, 'USD');
  assert.equal(unit.symbol, 'USD');
  assert.equal(unit.name, 'US Dollar');
  assert.equal(unit.dimension, 'Currency');
  assert.equal(unit.baseFactor, 1);
  assert.equal(unit.baseUnit, 'USD');

  const registryResult = verifyNamespaceRegistry(NamespaceRegistry);

  const authority = evaluateAuthority(makeAuthorityConfig(), makeAuthorityRequest());
  assert.equal(typeof authority.traceJson, 'string');
  assert.equal(typeof authority.decisionJson, 'string');
  assert.match(authority.traceJson, /req-001/);
  const decision = JSON.parse(authority.decisionJson);
  assert.equal(decision.final_decision, 'not_applicable');
  assert.equal(FinalDecision.Allow, 0);
  assert.equal(FinalDecision.Deny, 1);
  assert.equal(FinalDecision.Escalate, 2);
  assert.equal(FinalDecision.NotApplicable, 3);
  assert.equal(FinalDecision.Reject, 4);
  assert.throws(() => evaluateAuthority('not valid json', makeAuthorityRequest()), Error);

  const esm = await importPackage(upstream);
  const esmGraph = esm.Graph ?? esm.default?.Graph;
  assert.equal(typeof esmGraph, 'function');
  const esmParsed = esmGraph.parse('Entity "Esm"');
  assert.equal(esmParsed.entityCount(), 1);

  return {
    result: {
      manifest: {
        main: pkg.main,
        types: pkg.types,
        optionalBindings: Object.keys(optional).length,
      },
      native: {
        target: api.__napiBindingTarget,
        loaded: true,
      },
      primitives: {
        entities: graph.entityCount(),
        resources: graph.resourceCount(),
        flows: graph.flowCount(),
        flowQuantity: flow.quantity,
        instanceNamespace: instance.namespace,
      },
      dsl: {
        entities: parsed.entityCount(),
        policies: parsed.allPolicies().length,
        policyExpression: parsed.allPolicies()[0].expression,
        metrics: parsed.allMetrics().length,
        mappings: parsed.allMappings().length,
        projections: parsed.allProjections().length,
        dimensions: parsed.allDimensions().length,
        units: parsed.allUnits().length,
        ASTDeclarations: ast.declarations.length,
      },
      sourceMap: {
        entities: mappedNames,
        contractSchema: contract.schema_version,
      },
      calm: {
        nodes: calmDocument.nodes.length,
        entities: imported.entityCount(),
        resources: imported.resourceCount(),
        flows: imported.flowCount(),
      },
      formatter: {
        output: formatted,
        formattedPasses: true,
        unformattedFails: true,
      },
      policy: {
        satisfied: satisfied.isSatisfiedTristate,
        violated: violated.isSatisfiedTristate,
        unknown: unknown.isSatisfiedTristate ?? null,
        booleanMode: booleanMode.isSatisfied,
        toggleRestored: policyGraph.useThreeValuedLogic(),
      },
      expression: {
        normalized: normalized.toStringRepr(),
        conjunction: conjunction.normalize().toStringRepr(),
        negation: negation.normalize().toStringRepr(),
      },
      units: {
        dimension: dimension.name,
        symbol: unit.symbol,
      },
      registry: registryResult,
      authority: {
        finalDecision: decision.final_decision,
        traceContainsRequestId: true,
      },
      esm: true,
    },
    assets: [],
  };
}
