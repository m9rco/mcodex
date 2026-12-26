import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { providerArguments, codexArguments, gatewayCatalog } from '../src/provider.js';

const { catalogs } = JSON.parse(await readFile(new URL('../src/agent-compatibility.json', import.meta.url), 'utf8'));
const options = { origin: 'http://127.0.0.1:4321', model: 'gpt-6.1-sol' };
const values = args => Object.fromEntries(args.filter((_, index) => index % 2).map(value => {
  const index = value.indexOf('=');
  return [value.slice(0, index), JSON.parse(value.slice(index + 1))];
}));

for (const metadata of catalogs) {
  const catalogFile = new URL('../src/' + metadata.catalog, import.meta.url);
  test(metadata.catalog + ' preserves all upstream metadata except declared V2 wire formats', async () => {
    const original = JSON.parse(await readFile(catalogFile, 'utf8'));
    const changed = new Set(metadata.overrides);
    assert.equal(changed.size, metadata.overrides.length);
    for (const model of original.models) {
      if (changed.delete(model.slug)) {
        assert.equal(model.multi_agent_version, 'v1');
        model.multi_agent_version = 'v2';
      } else assert.notEqual(model.multi_agent_version, 'v2');
    }
    assert.equal(changed.size, 0, 'every declared override must exist');
    assert.equal(createHash('sha256').update(JSON.stringify(original)).digest('hex'), metadata.sourceSemanticSha256,
      'prompts, context windows, capabilities and unrelated metadata must match upstream');
  });

  test(metadata.catalog + ' matches its exact tested engines and overrides saved V2 settings', () => {
    for (const version of metadata.engineVersions) {
      const config = values(providerArguments({ ...options, engine: { version, source: 'bundled' } }));
      assert.equal(config['features.multi_agent_v2'], false);
      assert.equal(config.model_catalog_json, fileURLToPath(catalogFile));
      assert.equal(config.model, version === '0.180.0' ? undefined : options.model);
      assert.equal(config['features.multi_agent'], undefined, 'do not enable agents against user preference');
    }
  });
}

test('the release engine has an explicitly verified compatibility catalog', async () => {
  const release = JSON.parse(await readFile(new URL('../scripts/runtime-release.json', import.meta.url), 'utf8'));
  const engine = JSON.parse(await readFile(new URL('../src/engine-compatibility.json', import.meta.url), 'utf8'));
  const versions = catalogs.flatMap(entry => entry.engineVersions);
  assert.deepEqual(versions.sort(), engine.tested_versions.sort());
  assert.equal(new Set(versions).size, versions.length);
  assert.ok(versions.includes(release.codexVersion), 'new bundled engines require agent acceptance and matching metadata');
});

test('gateway picker uses trusted model capabilities and only listed models in account order', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'mcodex-models-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const engine = { version: '0.180.0' };
  const models = [{ id: 'gpt-6.2-sol', context_window: 1, multi_agent_version: 'v2', model_messages: 'untrusted' },
    { id: 'gpt-6.3-astra' }, { id: 'gpt-6.2-sol' }, { id: 'gpt-6.2-astra' }, { id: 'gpt-6.1-terra' },
    { id: 'gpt-5.6-sol' }, { id: 'codex-auto-review' }, { id: 'future-model' }];
  assert.equal(await gatewayCatalog({ version: '9.0.0' }, { directory, models }), undefined);
  const file = await gatewayCatalog(engine, { directory, models });
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const scoped = JSON.parse(await readFile(file, 'utf8')).models;
  const visible = scoped.filter(item => item.visibility === 'list').sort((a, b) => a.priority - b.priority);
  assert.deepEqual(visible.map(item => item.slug),
    ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-5.6-sol']);
  assert.equal(visible[0].context_window, 500000);
  assert.equal(visible[1].context_window, 272000);
  assert.notEqual(visible[0].model_messages, 'untrusted');
  assert.ok(visible.every(item => item.multi_agent_version === 'v1'));
  assert.equal(visible.at(-1).upgrade, null, 'no upgrade suggestion to an unavailable model');
  assert.equal(scoped.some(item => item.slug === 'future-model'), false);
  assert.equal(values(providerArguments({ ...options, engine, catalog: file })).model_catalog_json, file);
});

test('unknown external engines do not receive metadata from a different engine version', () => {
  for (const engine of [undefined, { version: '9.0.0', source: 'external' }]) {
    const config = values(providerArguments({ ...options, engine }));
    assert.equal(config.model_catalog_json, undefined);
    assert.equal(config['features.multi_agent_v2'], undefined);
  }
});

test('explicit catalog overrides remain ordered after subscription defaults', () => {
  const defaults = providerArguments({ ...options, engine: { version: '0.163.0', source: 'bundled' } });
  const args = codexArguments(defaults, ['exec', '-c', 'model_catalog_json="/custom/catalog.json"', 'prompt']);
  const configs = args.filter((argument, index) => index > 0 && args[index - 1] === '-c');
  assert.match(configs.at(-1), /^model_catalog_json="\/custom\/catalog.json"$/);
  assert.ok(configs.some(config => config.startsWith('model_catalog_json=') && config.includes('codex-models.json')));
});
