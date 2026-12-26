import { readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const agentCompatibility = JSON.parse(readFileSync(new URL('./agent-compatibility.json', import.meta.url), 'utf8'));

function compatibleCatalog(engine) {
  const entry = agentCompatibility.catalogs.find(item => item.engineVersions.includes(engine?.version));
  return entry && fileURLToPath(new URL(entry.catalog, import.meta.url));
}

// The gateway supplies account-specific IDs, not trusted instructions or tool
// definitions. Keep the engine's own metadata (including hidden helper models)
// and limit the picker to the intersection, in gateway order.
export async function gatewayCatalog(engine, { directory, models }) {
  const source = compatibleCatalog(engine);
  if (!source || !directory || !models) return source;
  const catalog = JSON.parse(await readFile(source, 'utf8'));
  const order = new Map();
  for (const item of models) {
    if (item?.id && !order.has(item.id)) order.set(item.id, order.size + 1);
  }
  for (const model of catalog.models) {
    if (model.visibility !== 'list') continue;
    if (!order.has(model.slug)) model.visibility = 'hide';
    else model.priority = order.get(model.slug);
    if (model.upgrade && !order.has(model.upgrade.model)) model.upgrade = null;
  }
  const filename = path.join(directory, 'codex-models.json');
  await writeFile(filename, JSON.stringify(catalog), { mode: 0o600, flag: 'wx' });
  return filename;
}

export function providerArguments({ origin, model, engine, catalog = compatibleCatalog(engine) }) {
  const values = {
    // The official updater installs a separate global Codex. The exact bundled
    // engine is maintained with mcodex; explicitly selected engines own updates.
    ...(engine?.source === 'bundled' ? { check_for_update_on_startup: false } : {}),
    // Login startup files can cd to HOME after the executor sets its workdir,
    // especially when shell snapshots are disabled or unavailable. Inherit the
    // caller's environment without rerunning login profiles. User -c overrides
    // follow these defaults and can explicitly opt back in.
    allow_login_shell: false,
    // A false V2 feature flag alone does not override the model's V2 metadata.
    // Version-matched catalogs use V1 function/custom tool history.
    ...(catalog ? {
      'features.multi_agent_v2': false,
      model_catalog_json: catalog,
    } : {}),
    model_provider: 'mcodex',
    model,
    'model_providers.mcodex.name': 'mcodex gateway',
    'model_providers.mcodex.base_url': `${origin}/v1`,
    'model_providers.mcodex.env_key': 'MCODEX_LOCAL_KEY',
    'model_providers.mcodex.wire_api': 'responses',
    'model_providers.mcodex.requires_openai_auth': false,
    'model_providers.mcodex.supports_websockets': false,
    'model_providers.mcodex.request_max_retries': 0,
    'model_providers.mcodex.stream_max_retries': 0,
    'model_providers.mcodex.stream_idle_timeout_ms': 300000,
  };
  return Object.entries(values).flatMap(([name, value]) => ['-c', `${name}=${JSON.stringify(value)}`]);
}

export function chooseModel(models, requested) {
  const ids = models.map(item => item?.id).filter(id => typeof id === 'string' && id.length > 0);
  if (requested) {
    if (!ids.includes(requested)) throw new Error(`Model ${requested} is unavailable on this gateway. Run mcodex doctor to list models, then use mcodex -m <id>.`);
    return requested;
  }
  if (!ids.length) throw new Error('The gateway returned no available models.');
  return ids[0];
}

// Codex's global repeatable -c flag is replaced, not merged, when a subcommand
// also supplies -c. Hoist user overrides into the same scope as our defaults,
// retaining their order and treating everything after -- as literal arguments.
function parseCodexArguments(args) {
  const overrides = [];
  const forwarded = [];
  let model;
  let configuredModel;
  // These root options consume the next token even when it names a command.
  const valueOptions = new Set(['-p', '--profile', '-C', '--cd',
    '-s', '--sandbox', '-a', '--ask-for-approval', '-i', '--image', '--add-dir',
    '--enable', '--disable', '--local-provider', '--remote', '--remote-cwd', '--remote-auth-token-env']);
  let commandSeen = false;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--') {
      forwarded.push(...args.slice(index));
      break;
    }
    if (argument === '-m' || argument === '--model') {
      model = args[++index];
      if (!model || model.startsWith('-')) throw new Error(`Missing value for ${argument}.`);
      forwarded.push(argument, model);
      continue;
    }
    if (argument.startsWith('--model=') || argument.startsWith('-m')) {
      model = argument.replace(/^(?:--model=|-m=?)/, '');
      if (!model) throw new Error(`Missing value for ${argument}.`);
      forwarded.push(argument);
      continue;
    }
    if (!commandSeen && valueOptions.has(argument)) {
      forwarded.push(argument);
      if (index + 1 < args.length) forwarded.push(args[++index]);
      continue;
    }
    if (!commandSeen && !argument.startsWith('-')) {
      commandSeen = true;
      // These commands can own a trailing external argv without a -- marker.
      // Its bash -c (or executable --config) belongs to the external program.
      if (argument === 'sandbox' || argument === 'mcp') {
        forwarded.push(...args.slice(index));
        break;
      }
    }
    let value;
    if (argument === '-c' || argument === '--config') {
      value = args[++index];
      if (!value || value.startsWith('-')) throw new Error(`Missing value for ${argument}.`);
    } else if (argument.startsWith('--config=')) {
      value = argument.slice('--config='.length);
    } else if (argument.startsWith('-c') && !argument.startsWith('--')) {
      value = argument.slice(2).replace(/^=/, '');
    } else {
      forwarded.push(argument);
      continue;
    }
    overrides.push('-c', value);
    // Recognize simple model IDs only. Leave other TOML parsing to Codex.
    const selection = value.match(/^\s*model\s*=\s*(["']?)([\w./:-]+)\1\s*$/);
    if (selection) configuredModel = selection[2];
  }
  return { overrides, forwarded, model: model ?? configuredModel };
}

export function requestedModel(args) {
  return parseCodexArguments(args).model;
}

export function codexArguments(defaults, args) {
  const { overrides, forwarded } = parseCodexArguments(args);
  return [...defaults, ...overrides, ...forwarded];
}
