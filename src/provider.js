import { readFileSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const agentCompatibility = JSON.parse(readFileSync(new URL('./agent-compatibility.json', import.meta.url), 'utf8'));
const modernCli = engine => engine?.version === '0.180.0';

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
    // An override here outranks the preference saved by /model, even after
    // restarting. The current CLI has a conversation-scoped --model flag.
    ...(!modernCli(engine) ? { model } : {}),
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

// Other first positional values are interactive prompts, resume or fork.
const nonTuiCommands = new Set(['agents', 'exec', 'e', 'review', 'login', 'logout', 'mcp', 'plugin',
  'app-server', 'remote-control', 'app', 'completion', 'update', 'doctor', 'sandbox', 'debug',
  'queue', 'archive', 'delete', 'migrate-rollouts', 'migrate-nfs-db', 'unarchive', 'exec-server',
  'features', 'help']);

// Codex's global repeatable -c flag is replaced, not merged, when a subcommand
// also supplies -c. Hoist user overrides into the same scope as our defaults,
// retaining their order and treating everything after -- as literal arguments.
function parseCodexArguments(args, modern = false) {
  const overrides = [];
  const forwarded = [];
  let model;
  let configuredModel;
  let noDaemon = false;
  let remote = false;
  let profile = false;
  let oss = false;
  let ignoreUserConfig = false;
  let command;
  let execSubcommand;
  // These root options consume the next token even when it names a command.
  const valueOptions = new Set(['-p', '--profile', '-C', '--cd',
    '-s', '--sandbox', '-a', '--ask-for-approval', '-i', '--image', '--add-dir',
    '--enable', '--disable', '--local-provider', '--remote', '--remote-cwd', '--remote-auth-token-env',
    '--env', '--effort', '--verbosity', '--web-search', '--reasoning-summary', '--service-tier',
    '--output-schema', '--output-last-message', '-o', '--approvals-reviewer', '--thread-source']);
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
    if (argument === '--no-daemon') noDaemon = true;
    if (argument === '--oss') oss = true;
    if (argument === '--remote' || argument.startsWith('--remote=') || argument === '--cloud') remote = true;
    if (argument === '--profile' || argument.startsWith('--profile=') || argument.startsWith('-p')) profile = true;
    if (argument === '--ignore-user-config') ignoreUserConfig = true;
    if (valueOptions.has(argument)) {
      forwarded.push(argument);
      if (index + 1 < args.length) forwarded.push(args[++index]);
      continue;
    }
    if (command === undefined && !argument.startsWith('-')) {
      command = argument;
      // These commands can own a trailing external argv without a -- marker.
      // Its bash -c (or executable --config) belongs to the external program.
      if (argument === 'sandbox' || argument === 'mcp') {
        forwarded.push(...args.slice(index));
        break;
      }
    } else if ((command === 'exec' || command === 'e') && !argument.startsWith('-')) {
      execSubcommand ??= argument;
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
    // Recognize simple model IDs only. Leave other TOML parsing to Codex.
    const selection = value.match(/^\s*model\s*=\s*(["']?)([\w./:-]+)\1\s*$/);
    if (selection) configuredModel = selection[2];
    if (!modern || !selection) overrides.push('-c', value);
  }
  const localTui = !remote && !nonTuiCommands.has(command);
  const resume = ['resume', 'fork'].includes(command) || ['resume', 'fork'].includes(execSubcommand);
  const useDefault = !resume && !remote && !profile && !oss && (localTui || command === 'exec' || command === 'e');
  return { overrides, forwarded, model: model ?? configuredModel, modelFlag: model,
    localTui, noDaemon, useDefault, ignoreUserConfig };
}

export function requestedModel(args) {
  return parseCodexArguments(args).model;
}

// Only recognize the simple, top-level preference written by Codex's /model.
// Never copy user TOML into the tunnel or interpret nested provider settings.
export async function savedCodexModel(engine, args, env = process.env) {
  if (!modernCli(engine)) return;
  const { model, useDefault, ignoreUserConfig } = parseCodexArguments(args);
  if (model || !useDefault || ignoreUserConfig) return;
  const root = env.CODEX_HOME || path.join(env.HOME || homedir(), '.codex');
  const file = path.join(root, 'config.toml');
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > 1024 * 1024) return;
    for (const line of (await readFile(file, 'utf8')).split(/\r?\n/)) {
      if (/^\s*(#|$)/.test(line)) continue;
      if (/^\s*\[|"""|'''/.test(line)) break;
      const match = line.match(/^\s*model\s*=\s*(["'])([\w./:-]+)\1\s*(?:#.*)?$/);
      if (match) return match[2];
    }
  } catch {
    // Config loading and error reporting belong to Codex.
  }
}

export function codexArguments(defaults, args, { engine, model } = {}) {
  const modern = modernCli(engine);
  const parsed = parseCodexArguments(args, modern);
  const { overrides, forwarded } = parsed;
  const flags = [];
  if (modern) {
    // The ephemeral loopback provider and its key belong to this process.
    // Explicitly select embedded mode for local TUI sessions only.
    if (parsed.localTui && !parsed.noDaemon) flags.push('--no-daemon');
    const choice = parsed.model ?? (parsed.useDefault ? model : undefined);
    if (!parsed.modelFlag && choice) flags.push('--model', choice);
  }
  return [...defaults, ...overrides, ...flags, ...forwarded];
}
