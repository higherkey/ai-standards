#!/usr/bin/env node

import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import readline from 'readline';
import os from 'os';
import { targets, targetNames } from './targets/index.js';
import { readManifest } from './targets/shared.js';
import { installPack, PACK_NAME } from './packs.js';

const sourceDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_NAME = '.ai-standards.json';
const INSTALL_HOOKS = ['preinstall', 'install', 'postinstall', 'prepare'];

const usage = `
@higherkey/ai-standards sync CLI

Usage:
  npx ai-standards-sync --agent <name[,name]|all> [options]

Options:
  -a, --agent      Tool(s) to sync: ${targetNames.join(', ')}, or "all" (comma-separated list allowed)
  -y, --yes        Confirm "all" without prompting (required when non-interactive)
  -f, --force      Replace every locally edited managed file with the package version
                   (your copy is saved under .ai-standards-backup/ first)
  -g, --global     User-level install into your home directory (see Global install)
  -t, --target     Target directory (default: current working directory; with --global it
                   replaces the home directory as the base, e.g. for testing)
  -p, --pack       Pack(s) to install, comma-separated or repeated. 'standards' (the default) is the rules and
                   skills sync. <name>=<file.tgz> installs a project-relative npm tarball and registers its
                   MCP server in .mcp.json (Claude Code project setup only)
  --skip-web-guidance  Save a preference to skip the four web guidance skills
  -h, --help       Show this help message

Agent resolution (first match wins):
  1. --agent
  2. ${CONFIG_NAME} in the target directory, e.g. { "agents": ["claude"] }
  3. Existing Codex and Antigravity manifests, then legacy Antigravity detection
  4. An interactive prompt (TTY only; the choice is saved to ${CONFIG_NAME})
  There is no default. Without a choice the CLI exits with an error.

Upgrades and local edits:
  Each sync compares every managed file (skills, Claude subagents, the rules file)
  with what it last installed (.ai-standards-base/). Unedited files are updated.
  Edited files whose upstream is unchanged are kept. If both changed, a 3-way
  merge (git merge-file) is applied when clean; otherwise (or with no merge base)
  your file is kept and the package version is written next to it as
  <file>.ai-standards-new. Interactive runs prompt instead. Replaced files are
  backed up to .ai-standards-backup/. Files you add yourself are never touched.

Global install (--global):
  claude        ~/.claude/skills/, ~/.claude/agents/rails-*.md, ~/.claude/rules/ai-standards.md
                (CLAUDE.md and settings.json are never touched)
  codex         ~/.agents/skills/, ~/.codex/AGENTS.md
  antigravity   ~/.gemini/config/skills/, ~/.gemini/config/rules/AGENTS.md, and
                ~/.gemini/config/skills.json (an entry for "skills" is added if missing)
  The config file is ~/.ai-standards.json. Manifest, .ai-standards-base/ snapshots, backups
  and sidecars live under each root, next to the real files. Personal skills with the same
  name as a packaged one are protected by the edit-aware pipeline: an existing unmanaged
  file that differs is treated as edited (kept + <file>.ai-standards-new non-interactively,
  prompted interactively). In Claude Code, user-level skills override same-named project skills.

Targets:
${targetNames.map((n) => `  ${n.padEnd(12)} ${targets[n].describe}`).join('\n')}

Best Practices:
  To run automatically on installations, add this to your package.json:
    "scripts": {
      "postinstall": "ai-standards-sync"
    }
  and commit ${CONFIG_NAME} so every install knows which tool(s) to sync.

  Git hygiene:
  Projects you own: commit the installed files (including .ai-standards-base/,
    the merge base) so teammates and CI get the same standards. Ignore
    .ai-standards-backup/ and *.ai-standards-new.
    Contribution mode (repos owned by someone else): exclude only the managed
    paths in that clone's .git/info/exclude. Not a global excludes file: it
    would also hide branch notes in your own repos.
    Never exclude all of .claude/, which also holds your own settings:
      /.agents/
      /.claude/skills/
      /.claude/agents/rails-*.md
      /.claude/rules/ai-standards.md
      /.claude/.ai-standards-manifest.json
      /.claude/.ai-standards-base/
      /.claude/.ai-standards-backup/
      *.ai-standards-new
      /.ai-standards.json
      /docs/branch-notes/
      /task.md
      /walkthrough.md
`;

class UsageError extends Error {}

function parseArgs() {
  const args = process.argv.slice(2);
  const options = { packs: Object.create(null), help: false, force: false, yes: false, global: false, agent: null, target: process.cwd(), targetGiven: false };

  const valueOf = (i, flag) => {
    const next = args[i + 1];
    if (!next || next.startsWith('-')) throw new UsageError(`${flag} requires a value.`);
    return next;
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--force' || arg === '-f') {
      options.force = true;
    } else if (arg === '--global' || arg === '-g') {
      options.global = true;
    } else if (arg === '--yes' || arg === '-y') {
      options.yes = true;
    } else if (arg === '--agent' || arg === '-a') {
      options.agent = valueOf(i++, arg);
    } else if (arg === '--target' || arg === '-t') {
      options.target = path.resolve(valueOf(i++, arg));
      options.targetGiven = true;
    } else if (arg === '--pack' || arg === '-p') {
      for (const item of valueOf(i++, arg).split(',').map((v) => v.trim()).filter(Boolean)) {
        const [name, ...rest] = item.split('=');
        const tarball = rest.join('=');
        if (!PACK_NAME.test(name)) throw new UsageError(`Invalid pack name "${name}". Use 'standards' or <name>=<file.tgz> with a lowercase name.`);
        if (name === 'standards' ? tarball : (!tarball || (Object.hasOwn(options.packs, name) && options.packs[name] !== tarball))) {
          throw new UsageError(name === 'standards' ? 'The standards pack takes no tarball.' : `--pack ${name} needs a tarball: --pack ${name}=<file.tgz>.`);
        }
        if (name !== 'standards') options.packs[name] = tarball;
      }
    } else if (arg === '--skip-web-guidance') {
      options.skipWebGuidance = true;
    }
  }
  // Base directory all targets install under: the home directory for --global unless --target is explicit.
  options.base = options.global && !options.targetGiven ? os.homedir() : options.target;
  return options;
}

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (answer) => { rl.close(); resolve(answer.trim()); }));
}

function parseNames(list) {
  const names = (Array.isArray(list) ? list : String(list).split(',')).map((n) => String(n).trim().toLowerCase()).filter(Boolean);
  if (names.length === 0) throw new UsageError('No agent specified.');
  const unknown = names.filter((n) => n !== 'all' && !targets[n]);
  if (unknown.length) {
    throw new UsageError(`Unknown agent "${unknown.join('", "')}". Valid agents: ${targetNames.join(', ')}, all.`);
  }
  return names;
}

function readConfig(targetDir, ignoreInvalid) {
  const file = path.join(targetDir, CONFIG_NAME);
  if (!fs.existsSync(file)) return null;
  let config;
  try {
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Expected a JSON object.');
    if (Object.hasOwn(config, 'skipWebGuidance') && typeof config.skipWebGuidance !== 'boolean') {
      throw new Error('skipWebGuidance must be true or false.');
    }
  } catch (error) {
    if (ignoreInvalid) return null;
    throw new UsageError(`Could not parse ${CONFIG_NAME}: ${error.message}`);
  }
  return config;
}

function isInteractive(inHook) {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI && !inHook);
}

function installedProjectTargets(targetDir) {
  const manifest = readManifest(targetDir);
  const shared = readManifest(path.join(targetDir, '.agents'));
  const codex = manifest?.target === 'codex'
    || (manifest?.target === undefined && manifest?.rules === 'AGENTS.md')
    || shared?.target === 'codex' || (shared?.skillUsers?.codex?.length ?? 0) > 0;
  const antigravity = shared?.target === 'antigravity' || shared?.rules === 'AGENTS.md'
    || (!codex && fs.existsSync(path.join(targetDir, '.agents/skills/plan-review/SKILL.md')));
  return [codex && 'codex', antigravity && 'antigravity'].filter(Boolean);
}

// Returns { names, confirmAll, save }: confirmAll means "all" needs confirmation; save means persist the choice.
async function resolveAgents(options, inHook, configured) {
  if (options.agent) return { names: parseNames(options.agent), confirmAll: true };

  if (configured) {
    if (!Array.isArray(configured.agents)) throw new UsageError(`${CONFIG_NAME} must look like { "agents": ["claude"] }.`);
    return { names: parseNames(configured.agents), confirmAll: false };
  }

  const installed = options.global ? [] : installedProjectTargets(options.base);
  if (installed.length) {
    const labels = installed.map((name) => name === 'codex' ? 'Codex' : 'Antigravity');
    console.log(`ℹ️ Detected an existing ${labels.join(' and ')} install. Add ${CONFIG_NAME} with ${JSON.stringify({ agents: installed })} (or pass --agent) to make this explicit.`);
    return { names: installed, confirmAll: false };
  }

  if (isInteractive(inHook)) {
    const answer = await ask(`Which tool(s) should be synced? (${targetNames.join(', ')}, all): `);
    // The choice is saved only after any "all" confirmation, so a cancel leaves nothing behind.
    return { names: parseNames(answer), confirmAll: true, save: true };
  }

  throw new UsageError(`No agent selected. Pass --agent <${targetNames.join('|')}|all> or add ${CONFIG_NAME}.`);
}

async function confirmAll(options) {
  if (options.yes) return;
  if (!isInteractive(false)) throw new UsageError('"all" writes files for every supported tool. Re-run with --yes to confirm.');
  const answer = await ask(`Sync all targets (${targetNames.join(', ')})? [y/N] `);
  if (!/^y(es)?$/i.test(answer)) throw new UsageError('Cancelled.');
}

async function run() {
  const inHook = INSTALL_HOOKS.includes(process.env.npm_lifecycle_event);

  try {
    const options = parseArgs();
    if (options.help) {
      console.log(usage);
      return;
    }

    const config = readConfig(options.base, options.agent && !options.skipWebGuidance && !Object.keys(options.packs).length);
    const { names, confirmAll: needsConfirm, save } = await resolveAgents(options, inHook, config);
    if (names.includes('all') && needsConfirm) await confirmAll(options);
    const selected = names.includes('all') ? targetNames : [...new Set(names)];
    const artifactPacks = Object.entries(options.packs);
    if (artifactPacks.length) {
      if (options.global || inHook || !selected.includes('claude')) {
        throw new UsageError('--pack <name>=<tarball> is for explicit Claude Code project setup.');
      }
      for (const [name, tarball] of artifactPacks) installPack(options.base, name, tarball);
    }

    if (save || (artifactPacks.length && !config) || (options.skipWebGuidance && config?.skipWebGuidance !== true)) {
      const updated = { ...config, agents: Array.isArray(config?.agents) ? config.agents : selected };
      if (options.skipWebGuidance) updated.skipWebGuidance = true;
      fs.mkdirSync(options.base, { recursive: true });
      fs.writeFileSync(path.join(options.base, CONFIG_NAME), JSON.stringify(updated, null, 2) + '\n');
      console.log(`✅ Saved choice to ${CONFIG_NAME}.`);
    }

    const ctx = { sourceDir, targetDir: options.base, global: options.global, force: options.force, skipWebGuidance: options.skipWebGuidance ?? config?.skipWebGuidance, interactive: isInteractive(inHook), ask, log: console.log };
    console.log('🔄 Synchronizing AI rules & skills...');
    for (const name of selected) await targets[name].install(ctx);
    console.log('🎉 AI Rules & Skills synchronized successfully!');
  } catch (error) {
    console.error(`❌ Error synchronizing AI rules: ${error.message}`);

    // Never crash an installer: under install hooks, warn and continue.
    if (inHook) {
      console.warn('⚠️ Warning: AI standards sync did not complete, but installer will continue.');
      process.exit(0);
    }
    process.exit(1);
  }
}

run();
