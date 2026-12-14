import { spawnSync } from 'child_process';
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath, pathToFileURL } from 'url';

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(repoDir, 'bin/cli.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-standards-test-'));
let counter = 0;

const AGENT_FILES = ['rails-explorer', 'rails-auditor', 'rails-implementer', 'rails-profiler', 'rails-test-engineer'];

// Hermetic env: no CI, no npm lifecycle event unless a case sets it.
function baseEnv(extra = {}) {
  const env = { ...process.env };
  delete env.CI;
  delete env.npm_lifecycle_event;
  return { ...env, ...extra };
}

// stdio is piped, so the CLI never sees a TTY.
function run(args, { env = {}, cliPath = cli, nodeArgs = [] } = {}) {
  const result = spawnSync(process.execPath, [...nodeArgs, cliPath, ...args], { env: baseEnv(env), encoding: 'utf8', stdio: 'pipe' });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

function freshDir() {
  const dir = path.join(root, `p${++counter}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const read = (dir, rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
const exists = (dir, rel) => fs.existsSync(path.join(dir, rel));

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const SKILL = 'skills/plan-review/SKILL.md';

// A throwaway copy of the package, so a test can play "older/newer release" without mocking.
function packageCopy(mutate = () => {}) {
  const pkg = freshDir();
  for (const item of ['bin', 'skills', 'targets', 'AGENTS.md', 'package.json']) {
    fs.cpSync(path.join(repoDir, item), path.join(pkg, item), { recursive: true });
  }
  fs.writeFileSync(path.join(pkg, 'known-hashes.json'), '{}');
  mutate(pkg);
  return { dir: pkg, cli: path.join(pkg, 'bin/cli.js') };
}
const sync = (pkg, dir, extra = []) => run(['-a', 'claude', '-t', dir, ...extra], { cliPath: pkg.cli });
const editFile = (base, rel, fn) => fs.writeFileSync(path.join(base, rel), fn(fs.readFileSync(path.join(base, rel), 'utf8')));
const lf = (text) => text.replace(/\r\n/g, '\n');
const manifestOf = (dir) => JSON.parse(read(dir, '.claude/.ai-standards-manifest.json'));

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('--help documents flags and hygiene', () => {
  const { status, out } = run(['--help']);
  assert.strictEqual(status, 0);
  for (const s of ['ai-standards-sync --agent', '--force', '--yes', '--agent', '/.claude/skills/', 'Never exclude all of .claude/']) {
    assert.ok(out.includes(s), `help missing "${s}"`);
  }
});

test('antigravity initial sync writes layout, adapter, and manifest', () => {
  const dir = freshDir();
  const { status } = run(['--agent', 'antigravity', '--target', dir]);
  assert.strictEqual(status, 0);
  assert.ok(exists(dir, '.agents/skills/plan-review/SKILL.md'));
  assert.ok(read(dir, '.agents/AGENTS.md').includes('<!-- ai-standards:adapter:antigravity -->'));
  assert.ok(exists(dir, '.agents/.ai-standards-manifest.json'));
  assert.ok(!exists(dir, '.claude'), 'claude files must not be written');
});

test('antigravity AGENTS.md keeps local edits (sidecar when base unknown), --force replaces with backup', () => {
  const dir = freshDir();
  run(['-a', 'antigravity', '-t', dir]);
  const file = path.join(dir, '.agents/AGENTS.md');
  fs.writeFileSync(file, '# Local Override Content');
  fs.rmSync(path.join(dir, '.agents/.ai-standards-base'), { recursive: true });
  const manifestPath = path.join(dir, '.agents/.ai-standards-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  delete manifest.files['AGENTS.md'];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));

  const second = run(['-a', 'antigravity', '-t', dir]);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '# Local Override Content');
  assert.ok(second.out.includes('AGENTS.md'), 'expected a note about AGENTS.md');
  assert.ok(exists(dir, '.agents/AGENTS.md.ai-standards-new'));

  run(['-a', 'antigravity', '-t', dir, '--force']);
  assert.ok(read(dir, '.agents/AGENTS.md').includes('ai-standards:adapter:antigravity'));
  assert.strictEqual(read(dir, '.agents/.ai-standards-backup/AGENTS.md'), '# Local Override Content');
});

test('claude sync writes skills, 5 agents, rules; --force replaces an edited rules file', () => {
  const dir = freshDir();
  assert.strictEqual(run(['--agent', 'claude', '--target', dir]).status, 0);
  assert.ok(exists(dir, '.claude/skills/plan-review/SKILL.md'));
  for (const a of AGENT_FILES) assert.ok(exists(dir, `.claude/agents/${a}.md`), `${a} missing`);
  const rules = read(dir, '.claude/rules/ai-standards.md');
  assert.ok(rules.startsWith('<!-- Managed by ai-standards-sync.'));
  assert.ok(rules.includes('Claude Code Adapter'));
  assert.ok(exists(dir, '.claude/.ai-standards-manifest.json'));
  assert.ok(!exists(dir, '.agents'), 'antigravity files must not be written');

  fs.writeFileSync(path.join(dir, '.claude/rules/ai-standards.md'), 'stale');
  run(['-a', 'claude', '-t', dir, '--force']);
  assert.ok(read(dir, '.claude/rules/ai-standards.md').includes('Claude Code Adapter'));
});

test('codex sync writes root AGENTS.md and project skills without touching MCP config', () => {
  const dir = freshDir();
  fs.mkdirSync(path.join(dir, '.codex'));
  fs.writeFileSync(path.join(dir, '.codex/config.toml'), '[mcp_servers.demo-tools]\ncommand = "node"\n');
  assert.strictEqual(run(['--agent', 'codex', '--target', dir]).status, 0);
  assert.ok(exists(dir, 'AGENTS.md'));
  assert.ok(read(dir, 'AGENTS.md').includes('OpenAI Codex Adapter'));
  assert.ok(exists(dir, '.agents/skills/plan-review/SKILL.md'));
  assert.ok(exists(dir, '.ai-standards-manifest.json'));
  assert.strictEqual(read(dir, '.codex/config.toml'), '[mcp_servers.demo-tools]\ncommand = "node"\n');
  assert.ok(!exists(dir, '.codex/AGENTS.md'));
  assert.ok(!exists(dir, '.claude'));
});

test('codex global sync writes Codex AGENTS.md and user skills', () => {
  const dir = freshDir();
  assert.strictEqual(globalRun(dir, 'codex').status, 0);
  assert.ok(exists(dir, '.codex/AGENTS.md'));
  assert.ok(read(dir, '.codex/AGENTS.md').includes('OpenAI Codex Adapter'));
  assert.ok(exists(dir, '.agents/skills/plan-review/SKILL.md'));
  assert.ok(!exists(dir, 'AGENTS.md'));
});

test('Codex install is auto-detected before the shared Antigravity skills fingerprint', () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Project instructions\n');
  assert.strictEqual(run(['--agent', 'codex', '--target', dir]).status, 0);
  const rules = read(dir, 'AGENTS.md');
  assert.ok(rules.startsWith('# Project instructions\n'));
  assert.ok(rules.includes('OpenAI Codex Adapter'));
  assert.ok(!exists(dir, 'AGENTS.md.ai-standards-new'));
  fs.unlinkSync(path.join(dir, '.agents', SKILL));
  const { status, out } = run(['--target', dir]);
  assert.strictEqual(status, 0, out);
  assert.strictEqual(read(dir, 'AGENTS.md'), rules);
  assert.ok(!exists(dir, '.agents/' + SKILL));
  assert.ok(out.includes('Detected an existing Codex install'), out);
  assert.ok(!exists(dir, '.agents/AGENTS.md'));
  assert.ok(!exists(dir, '.gemini'));
});

test('Codex upgrades its rule block and keeps project instructions outside it', () => {
  const dir = freshDir();
  const older = packageCopy();
  const newer = packageCopy((p) => editFile(p, 'targets/codex/adapter.md', (text) => text + '\nNew Codex rule.\n'));
  const install = (pkg, extra = []) => run(['-a', 'codex', '-t', dir, ...extra], { cliPath: pkg.cli });
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Project instructions\n');
  assert.strictEqual(install(older).status, 0);
  const original = read(dir, 'AGENTS.md');
  assert.strictEqual(install(newer).status, 0);
  const updated = read(dir, 'AGENTS.md');
  assert.ok(updated.includes('New Codex rule.'), updated);
  assert.strictEqual(updated.replace('\n\nNew Codex rule.\n', '\n'), original);
  editFile(dir, 'AGENTS.md', (text) => text.replace('New Codex rule.', 'Local change inside block.') + '\nLocal footer.\n');
  assert.strictEqual(install(newer, ['--force']).status, 0);
  assert.strictEqual(read(dir, 'AGENTS.md'), updated + '\nLocal footer.\n');
});

test('project targets do not prune shared skills until both drop them', () => {
  const older = packageCopy();
  const retired = 'skills/git-branch-cleanup/SKILL.md';
  const newer = packageCopy((p) => fs.unlinkSync(path.join(p, retired)));
  for (const first of ['antigravity', 'codex']) {
    const second = first === 'antigravity' ? 'codex' : 'antigravity';
    const dir = freshDir();
    const install = (pkg, agents) => run(['-a', agents, '-t', dir], { cliPath: pkg.cli });
    assert.strictEqual(install(older, `${first},${second}`).status, 0);
    assert.strictEqual(install(newer, first).status, 0);
    assert.ok(exists(dir, '.agents/' + retired));
    assert.strictEqual(install(older, second).status, 0);
    assert.ok(exists(dir, '.agents/' + retired));
    assert.strictEqual(install(newer, second).status, 0);
    assert.ok(!exists(dir, '.agents/' + retired));
    assert.ok(exists(dir, '.agents/AGENTS.md') && exists(dir, 'AGENTS.md'));
  }
});

test('plain sync upgrades both installed targets when there is no explicit config', () => {
  const dir = freshDir();
  const older = packageCopy();
  const newer = packageCopy((p) => {
    for (const target of ['antigravity', 'codex']) {
      editFile(p, `targets/${target}/adapter.md`, (text) => text + `\nNew ${target} rule.\n`);
    }
  });
  for (const target of ['antigravity', 'codex']) {
    assert.strictEqual(run(['-a', target, '-t', dir], { cliPath: older.cli }).status, 0);
  }
  const result = run(['-t', dir], { cliPath: newer.cli });
  assert.strictEqual(result.status, 0, result.out);
  assert.match(read(dir, 'AGENTS.md'), /New codex rule/);
  assert.match(read(dir, '.agents/AGENTS.md'), /New antigravity rule/);
});

test('Codex preserves a UTF-8 BOM when rewriting its managed rules', () => {
  const dir = freshDir();
  const args = ['-a', 'codex', '-t', dir];
  const result = run(args);
  assert.strictEqual(result.status, 0, result.out);
  const installed = read(dir, 'AGENTS.md');
  editFile(dir, 'AGENTS.md', (text) => '\uFEFF' + text.replace('OpenAI Codex Adapter', 'Local edit'));
  const upgrade = run([...args, '--force']);
  assert.strictEqual(upgrade.status, 0, upgrade.out);
  assert.strictEqual(read(dir, 'AGENTS.md'), '\uFEFF' + installed);
});

test('Codex refuses damaged markers during force and preserves the document', () => {
  const dir = freshDir();
  const args = ['-a', 'codex', '-t', dir];
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Project instructions\n');
  assert.strictEqual(run(args).status, 0);
  const installed = read(dir, 'AGENTS.md');
  const end = '<!-- ai-standards:codex:end -->';
  const skill = '.agents/' + SKILL;
  fs.writeFileSync(path.join(dir, skill), 'Local skill edit.\n');
  for (const document of [installed.replace(end, ''), installed + end + '\n']) {
    const damaged = document + '\nProject footer.\n';
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), damaged);
    const { status, out } = run([...args, '--force']);
    assert.strictEqual(status, 1, out);
    assert.match(out, /Invalid Codex rules markers/);
    assert.strictEqual(read(dir, 'AGENTS.md'), damaged);
    assert.strictEqual(read(dir, skill), 'Local skill edit.\n');
  }
});

test('plain sync retries a partial Codex setup and still detects Antigravity-only installs', () => {
  const dir = freshDir();
  const manifest = '.ai-standards-manifest.json';
  fs.mkdirSync(path.join(dir, manifest));
  assert.strictEqual(run(['-a', 'codex', '-t', dir]).status, 1);
  assert.ok(exists(dir, '.agents/.ai-standards-manifest.json'));
  fs.rmdirSync(path.join(dir, manifest));
  const retry = run(['-t', dir]);
  assert.strictEqual(retry.status, 0, retry.out);
  assert.match(read(dir, 'AGENTS.md'), /OpenAI Codex Adapter/);
  assert.strictEqual(JSON.parse(read(dir, manifest)).target, 'codex');
  assert.ok(!exists(dir, '.agents/AGENTS.md'));

  const antigravity = freshDir();
  assert.strictEqual(run(['-a', 'antigravity', '-t', antigravity]).status, 0);
  assert.match(run(['-t', antigravity]).out, /Detected an existing Antigravity install/);
  assert.ok(!exists(antigravity, 'AGENTS.md'));
});

test('Codex migrates earlier unmarked rules with appended notes', () => {
  const dir = freshDir();
  const oldRules = lf(read(repoDir, 'AGENTS.md')).trimEnd() + '\n\n'
    + lf(read(repoDir, 'targets/codex/adapter.md')).trimEnd() + '\n';
  const notes = '\r\n## Project notes\r\nThese stay outside the managed section.\r\n';
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '\uFEFF' + oldRules.replaceAll('\n', '\r\n') + notes);
  fs.mkdirSync(path.join(dir, '.ai-standards-base'));
  fs.writeFileSync(path.join(dir, '.ai-standards-base/AGENTS.md'), oldRules);
  fs.writeFileSync(path.join(dir, '.ai-standards-manifest.json'), JSON.stringify({
    manifestVersion: 2, files: { 'AGENTS.md': sha(lf(oldRules)) }, rules: 'AGENTS.md'
  }));
  const result = run(['-t', dir]);
  assert.strictEqual(result.status, 0, result.out);
  const migrated = read(dir, 'AGENTS.md');
  assert.ok(migrated.startsWith('\uFEFF<!-- ai-standards:codex:start -->\n'));
  assert.ok(migrated.endsWith('<!-- ai-standards:codex:end -->\n' + notes));
  assert.ok(!exists(dir, 'AGENTS.md.ai-standards-new'));
  assert.strictEqual(run(['-t', dir]).status, 0);
  assert.strictEqual(read(dir, 'AGENTS.md'), migrated);
});

test('Codex does not claim rules or skills from releases without its adapter', async () => {
  const { default: codex } = await import('../bin/targets/codex.js');
  const { fsSource } = await import('../bin/targets/shared.js');
  const prior = packageCopy((p) => fs.unlinkSync(path.join(p, 'targets/codex/adapter.md')));
  assert.strictEqual(codex.managed(fsSource(prior.dir)), null);
});

test('agent files have required frontmatter and read-only roles lack write tools', () => {
  const dir = freshDir();
  run(['-a', 'claude', '-t', dir]);
  for (const a of AGENT_FILES) {
    const text = read(dir, `.claude/agents/${a}.md`);
    for (const key of ['name', 'description', 'tools', 'model', 'effort']) {
      assert.ok(new RegExp(`^${key}: .+`, 'm').test(text), `${a} missing ${key}`);
    }
    assert.ok(/^description: .*Use when/m.test(text), `${a} description lacks "Use when"`);
  }
  for (const a of ['rails-explorer', 'rails-auditor']) {
    const tools = read(dir, `.claude/agents/${a}.md`).match(/^tools: (.+)$/m)[1];
    assert.ok(!/Edit|Write|Bash/.test(tools), `${a} must be read-only`);
  }
});

test('comma list syncs multiple targets', () => {
  const dir = freshDir();
  assert.strictEqual(run(['-a', 'claude,antigravity', '-t', dir]).status, 0);
  assert.ok(exists(dir, '.claude/skills') && exists(dir, '.agents/skills'));
});

test('"all" requires --yes when non-interactive', () => {
  const dir = freshDir();
  const denied = run(['-a', 'all', '-t', dir]);
  assert.strictEqual(denied.status, 1);
  assert.ok(denied.out.includes('--yes'));
  assert.ok(!exists(dir, '.claude') && !exists(dir, '.agents'));

  assert.strictEqual(run(['-a', 'all', '-y', '-t', dir]).status, 0);
  assert.ok(exists(dir, '.claude/skills') && exists(dir, '.agents/skills'));
});

test('no choice and no TTY exits 1 naming --agent', () => {
  const dir = freshDir();
  const { status, out } = run(['-t', dir]);
  assert.strictEqual(status, 1);
  assert.ok(out.includes('--agent'));
  assert.ok(!exists(dir, '.agents') && !exists(dir, '.claude'));
});

test('no choice under install hooks warns, exits 0, writes nothing', () => {
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
    const dir = freshDir();
    const { status, out } = run(['-t', dir], { env: { npm_lifecycle_event: hook } });
    assert.strictEqual(status, 0, hook);
    assert.ok(out.includes('Warning'), hook);
    assert.deepStrictEqual(fs.readdirSync(dir), [], hook);
  }
});

test('legacy fingerprint resolves to antigravity', () => {
  const dir = freshDir();
  fs.mkdirSync(path.join(dir, '.agents/skills/plan-review'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.agents/skills/plan-review/SKILL.md'), 'old');
  const { status, out } = run(['-t', dir]);
  assert.strictEqual(status, 0);
  assert.ok(out.includes('.ai-standards.json'), 'expected config hint');
  assert.strictEqual(read(dir, '.agents/skills/plan-review/SKILL.md'), 'old', 'unrecognised edited file is preserved');
  assert.ok(exists(dir, '.agents/skills/plan-review/SKILL.md.ai-standards-new'));
  assert.ok(!exists(dir, '.claude'));
});

test('a bare .agents/ dir is not a legacy fingerprint', () => {
  const dir = freshDir();
  fs.mkdirSync(path.join(dir, '.agents'));
  assert.strictEqual(run(['-t', dir]).status, 1);
});

test('.ai-standards.json is honored', () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, '.ai-standards.json'), JSON.stringify({ agents: ['claude'] }));
  assert.strictEqual(run(['-t', dir]).status, 0);
  assert.ok(exists(dir, '.claude/skills') && !exists(dir, '.agents'));
});

test('--agent overrides .ai-standards.json', () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, '.ai-standards.json'), JSON.stringify({ agents: ['claude'] }));
  run(['-a', 'antigravity', '-t', dir]);
  assert.ok(exists(dir, '.agents/skills') && !exists(dir, '.claude'));
});

test('manifest prunes removed managed skills and keeps user skills', () => {
  const dir = freshDir();
  run(['-a', 'claude', '-t', dir]);
  const manifestPath = path.join(dir, '.claude/.ai-standards-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  fs.mkdirSync(path.join(dir, '.claude/skills/retired-skill'));
  fs.writeFileSync(path.join(dir, '.claude/skills/retired-skill/SKILL.md'), 'x');
  fs.writeFileSync(path.join(dir, '.claude/agents/rails-retired.md'), 'x');
  fs.mkdirSync(path.join(dir, '.claude/skills/my-own-skill'));
  fs.writeFileSync(path.join(dir, '.claude/skills/my-own-skill/SKILL.md'), 'mine');
  fs.writeFileSync(path.join(dir, '.claude/agents/my-agent.md'), 'mine');
  manifest.skills.push('retired-skill');
  manifest.agents.push('rails-retired.md');
  manifest.files['skills/retired-skill/SKILL.md'] = sha('x');
  manifest.files['agents/rails-retired.md'] = sha('x');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));

  run(['-a', 'claude', '-t', dir]);
  assert.ok(!exists(dir, '.claude/skills/retired-skill'), 'retired skill should be pruned');
  assert.ok(!exists(dir, '.claude/agents/rails-retired.md'), 'retired agent should be pruned');
  assert.strictEqual(read(dir, '.claude/skills/my-own-skill/SKILL.md'), 'mine');
  assert.strictEqual(read(dir, '.claude/agents/my-agent.md'), 'mine');
});

test('unknown agent is an error listing valid names', () => {
  const dir = freshDir();
  const { status, out } = run(['-a', 'cursorx', '-t', dir]);
  assert.strictEqual(status, 1);
  assert.ok(out.includes('antigravity') && out.includes('claude'));
  assert.ok(!exists(dir, '.agents') && !exists(dir, '.claude'));
});

test('write errors fail normally but are non-fatal under postinstall', () => {
  const dir = freshDir();
  const blocker = path.join(dir, 'blocking-file');
  fs.writeFileSync(blocker, 'file content');
  const invalid = path.join(blocker, 'cannot_be_directory');

  assert.strictEqual(run(['-a', 'antigravity', '-t', invalid]).status, 1);
  assert.strictEqual(run(['-a', 'antigravity', '-t', invalid], { env: { npm_lifecycle_event: 'postinstall' } }).status, 0);
});

test('manifest v2 shape, snapshot, and no leftovers', () => {
  const dir = freshDir();
  run(['-a', 'claude', '-t', dir]);
  const m = manifestOf(dir);
  assert.strictEqual(m.manifestVersion, 2);
  assert.strictEqual(m.packageVersion, JSON.parse(fs.readFileSync(path.join(repoDir, 'package.json'), 'utf8')).version);
  assert.strictEqual(m.rules, 'rules/ai-standards.md');
  assert.ok(m.skills.includes('plan-review') && m.agents.includes('rails-auditor.md'));
  assert.match(m.files[SKILL], /^[0-9a-f]{64}$/);
  assert.ok(m.files['agents/rails-auditor.md'] && m.files['rules/ai-standards.md']);
  assert.strictEqual(read(dir, '.claude/.ai-standards-base/' + SKILL), read(dir, '.claude/' + SKILL));
  assert.ok(!exists(dir, '.claude/' + SKILL + '.ai-standards-new'));
});

test('unedited file is overwritten on upgrade', () => {
  const older = packageCopy();
  const newer = packageCopy((p) => editFile(p, SKILL, (t) => t + '\nNew upstream line.\n'));
  const dir = freshDir();
  sync(older, dir);
  const { status, out } = sync(newer, dir);
  assert.strictEqual(status, 0);
  assert.ok(read(dir, '.claude/' + SKILL).includes('New upstream line.'));
  assert.ok(/1 updated, 0 merged, 0 kept \(edited\), 0 conflicts/.test(out), out);
  assert.strictEqual(manifestOf(dir).files[SKILL], sha(lf(read(dir, '.claude/' + SKILL))));
});

test('edited file with unchanged upstream is kept', () => {
  const dir = freshDir();
  run(['-a', 'claude', '-t', dir]);
  editFile(path.join(dir, '.claude'), SKILL, (t) => 'MINE\n' + t);
  const { out } = run(['-a', 'claude', '-t', dir]);
  assert.ok(read(dir, '.claude/' + SKILL).startsWith('MINE'));
  assert.ok(out.includes('kept your edits (no upstream change)'), out);
  assert.ok(!exists(dir, '.claude/' + SKILL + '.ai-standards-new'));
});

test('both changed with a clean merge is auto-merged with a backup', () => {
  const older = packageCopy();
  const newer = packageCopy((p) => editFile(p, SKILL, (t) => t.trimEnd() + '\nUpstream tail line.\n'));
  const dir = freshDir();
  sync(older, dir);
  editFile(path.join(dir, '.claude'), SKILL, (t) => 'MY HEAD LINE\n\n' + t);
  const mine = read(dir, '.claude/' + SKILL);
  const { status, out } = sync(newer, dir);
  assert.strictEqual(status, 0);
  const merged = read(dir, '.claude/' + SKILL);
  assert.ok(merged.startsWith('MY HEAD LINE') && merged.includes('Upstream tail line.'));
  assert.ok(/1 merged/.test(out), out);
  assert.strictEqual(read(dir, '.claude/.ai-standards-backup/' + SKILL), mine);
  assert.strictEqual(lf(read(dir, '.claude/.ai-standards-base/' + SKILL)), lf(read(newer.dir, SKILL)));
});

test('conflicting edit keeps the user file and writes .ai-standards-new', () => {
  const older = packageCopy();
  const newer = packageCopy((p) => editFile(p, SKILL, (t) => 'UPSTREAM HEAD\n' + t));
  const dir = freshDir();
  sync(older, dir);
  editFile(path.join(dir, '.claude'), SKILL, (t) => 'MY HEAD\n' + t);
  const mine = read(dir, '.claude/' + SKILL);
  const { status, out } = sync(newer, dir);
  assert.strictEqual(status, 0);
  assert.strictEqual(read(dir, '.claude/' + SKILL), mine);
  assert.ok(read(dir, '.claude/' + SKILL + '.ai-standards-new').startsWith('UPSTREAM HEAD'));
  assert.ok(/1 conflicts/.test(out), out);
  assert.strictEqual(lf(read(dir, '.claude/.ai-standards-base/' + SKILL)), lf(read(older.dir, SKILL)), 'base must not advance when mine is kept');
});

test('--force takes the package version for edited files, with backup', () => {
  const dir = freshDir();
  run(['-a', 'claude', '-t', dir]);
  const original = read(dir, '.claude/' + SKILL);
  editFile(path.join(dir, '.claude'), SKILL, (t) => 'MINE\n' + t);
  const mine = read(dir, '.claude/' + SKILL);
  run(['-a', 'claude', '-t', dir, '--force']);
  assert.strictEqual(read(dir, '.claude/' + SKILL), original);
  assert.strictEqual(read(dir, '.claude/.ai-standards-backup/' + SKILL), mine);
});

test('CRLF-only difference counts as unedited', () => {
  const older = packageCopy();
  const newer = packageCopy((p) => editFile(p, SKILL, (t) => t + '\nNew upstream line.\n'));
  const dir = freshDir();
  sync(older, dir);
  editFile(path.join(dir, '.claude'), SKILL, (t) => t.replace(/\r?\n/g, '\r\n'));
  const { out } = sync(newer, dir);
  assert.ok(read(dir, '.claude/' + SKILL).includes('New upstream line.'));
  assert.ok(/0 kept \(edited\), 0 conflicts/.test(out), out);
});

test('legacy v1 manifest with content matching known-hashes is overwritten', () => {
  const legacy = 'legacy released content\n';
  const pkg = packageCopy((p) => fs.writeFileSync(path.join(p, 'known-hashes.json'),
    JSON.stringify({ claude: { [SKILL]: [sha(legacy)] } })));
  const dir = freshDir();
  fs.mkdirSync(path.join(dir, '.claude/skills/plan-review'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.claude/' + SKILL), legacy.replace(/\n/g, '\r\n'));
  fs.writeFileSync(path.join(dir, '.claude/.ai-standards-manifest.json'),
    JSON.stringify({ skills: ['plan-review'], agents: [], rules: 'rules/ai-standards.md' }));
  const { status, out } = sync(pkg, dir);
  assert.strictEqual(status, 0);
  assert.strictEqual(lf(read(dir, '.claude/' + SKILL)), lf(read(pkg.dir, SKILL)));
  assert.ok(!exists(dir, '.claude/' + SKILL + '.ai-standards-new'), out);
  assert.strictEqual(manifestOf(dir).manifestVersion, 2);
});

test('locally deleted managed file is not restored non-interactively', () => {
  const dir = freshDir();
  run(['-a', 'claude', '-t', dir]);
  fs.rmSync(path.join(dir, '.claude/agents/rails-profiler.md'));
  const { status, out } = run(['-a', 'claude', '-t', dir]);
  assert.strictEqual(status, 0);
  assert.ok(!exists(dir, '.claude/agents/rails-profiler.md'));
  assert.ok(out.includes('deleted locally'), out);
  assert.ok(manifestOf(dir).files['agents/rails-profiler.md'], 'still tracked, so it is not silently restored later');
  run(['-a', 'claude', '-t', dir, '--force']);
  assert.ok(exists(dir, '.claude/agents/rails-profiler.md'), '--force restores');
});

test('files removed upstream: unedited pruned, edited kept and released from management', () => {
  const gone = ['subagent-delegate-on-rails', 'git-branch-cleanup'];
  const older = packageCopy();
  const newer = packageCopy((p) => gone.forEach((g) => fs.rmSync(path.join(p, 'skills', g), { recursive: true })));
  const dir = freshDir();
  sync(older, dir);
  fs.appendFileSync(path.join(dir, '.claude/skills/git-branch-cleanup/SKILL.md'), '\nmy notes\n');
  const { status, out } = sync(newer, dir);
  assert.strictEqual(status, 0);
  assert.ok(!exists(dir, '.claude/skills/subagent-delegate-on-rails'), 'unedited removed skill pruned');
  assert.ok(read(dir, '.claude/skills/git-branch-cleanup/SKILL.md').includes('my notes'));
  assert.ok(out.includes('no longer shipped'), out);
  assert.ok(!manifestOf(dir).files['skills/git-branch-cleanup/SKILL.md']);
  assert.ok(!exists(dir, '.claude/.ai-standards-base/skills/git-branch-cleanup'));
});

test('interactive prompts: new package version, keep mine, and apply-to-all', async () => {
  const { syncTarget } = await import(pathToFileURL(path.join(repoDir, 'bin/sync.js')).href);
  const { default: claude } = await import(pathToFileURL(path.join(repoDir, 'bin/targets/claude.js')).href);
  const files = ['agents/rails-auditor.md', 'agents/rails-explorer.md', 'agents/rails-profiler.md'];
  const older = packageCopy();
  const newer = packageCopy((p) => files.forEach((f) => fs.appendFileSync(path.join(p, 'targets/claude', f), '\nupstream\n')));
  const dir = freshDir();
  const ctx = { targetDir: dir, log: () => {} };
  await syncTarget(claude, { ...ctx, sourceDir: older.dir });
  for (const f of files) editFile(path.join(dir, '.claude'), f, (t) => 'MINE\n' + t);
  fs.rmSync(path.join(dir, '.claude/.ai-standards-base'), { recursive: true });
  const asked = [];
  const answers = ['n', 'k!'];
  await syncTarget(claude, { ...ctx, sourceDir: newer.dir, interactive: true, ask: async (q) => { asked.push(q); return answers.shift(); } });
  assert.strictEqual(asked.length, 2, 'apply-to-all skips the third prompt');
  assert.deepStrictEqual(files.map((f) => read(dir, '.claude/' + f).startsWith('MINE')), [false, true, true]);
  assert.ok(exists(dir, '.claude/.ai-standards-backup/' + files[0]));
});

// Legacy (v1, no snapshot) antigravity install of `older`, with the older rules file shipped as a known base in `newer`.
function legacyAntigravity(edit) {
  const older = packageCopy();
  const newer = packageCopy((p) => editFile(p, 'AGENTS.md', (t) => 'UPSTREAM HEAD\n\n' + t));
  const dir = freshDir();
  const ag = (pkg, extra = []) => run(['-a', 'antigravity', '-t', dir, ...extra], { cliPath: pkg.cli });
  ag(older);
  const released = lf(read(dir, '.agents/AGENTS.md'));
  const baseDir = path.join(newer.dir, 'known-bases/antigravity/AGENTS.md');
  fs.mkdirSync(baseDir, { recursive: true });
  fs.writeFileSync(path.join(baseDir, sha(released) + '.md'), released);
  fs.rmSync(path.join(dir, '.agents/.ai-standards-base'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.agents/.ai-standards-manifest.json'),
    JSON.stringify({ skills: [], agents: [], rules: 'AGENTS.md' }));
  fs.writeFileSync(path.join(dir, '.agents/AGENTS.md'), edit(released));
  return { dir, newer, released, result: ag(newer) };
}

test('legacy install with appended local rules merges using a base inferred from release history', () => {
  const { dir, newer, released, result } = legacyAntigravity((t) => t + '\n## Local rules\n- my local rule\n');
  const merged = read(dir, '.agents/AGENTS.md');
  assert.strictEqual(result.status, 0);
  assert.ok(merged.startsWith('UPSTREAM HEAD'), 'new package content applied');
  assert.ok(merged.includes('## Local rules') && merged.includes('- my local rule'), 'local section kept');
  assert.ok(/inferred from release history/.test(result.out) && /1 merged/.test(result.out), result.out);
  assert.ok(!exists(dir, '.agents/AGENTS.md.ai-standards-new'));
  assert.ok(read(dir, '.agents/.ai-standards-backup/AGENTS.md').includes('- my local rule'));
  assert.strictEqual(lf(read(dir, '.agents/.ai-standards-base/AGENTS.md')), lf(read(newer.dir, 'AGENTS.md')).trimEnd() + '\n\n' + lf(read(newer.dir, 'targets/antigravity/adapter.md')).trimEnd() + '\n');
  assert.ok(released.length > 0);
});

test('legacy install: conflicting or heavily rewritten files are kept with a sidecar', () => {
  const close = legacyAntigravity((t) => 'MY HEAD\n\n' + t);
  assert.ok(read(close.dir, '.agents/AGENTS.md').startsWith('MY HEAD'));
  assert.ok(exists(close.dir, '.agents/AGENTS.md.ai-standards-new'));
  assert.ok(/1 conflicts/.test(close.result.out), close.result.out);

  const rewritten = legacyAntigravity(() => '# My own rules\n\nNothing like the original.\n');
  assert.strictEqual(read(rewritten.dir, '.agents/AGENTS.md'), '# My own rules\n\nNothing like the original.\n');
  assert.ok(exists(rewritten.dir, '.agents/AGENTS.md.ai-standards-new'));
  assert.ok(/no merge base/.test(rewritten.result.out), rewritten.result.out);
});

// ---------- global (user-level) installs; every run points --target at a temp base, never the real home ----------

const globalRun = (dir, agents, extra = []) => run(['--global', '-a', agents, '-t', dir, ...extra]);
const releasedAgents = () => {
  const d = path.join(repoDir, 'known-bases/antigravity/AGENTS.md');
  return fs.readFileSync(path.join(d, fs.readdirSync(d)[0]), 'utf8');
};

test('--global claude writes the Claude layout under the base and reports the real root', () => {
  const dir = freshDir();
  const { status, out } = globalRun(dir, 'claude');
  assert.strictEqual(status, 0, out);
  assert.ok(exists(dir, '.claude/skills/plan-review/SKILL.md') && exists(dir, '.claude/rules/ai-standards.md'));
  for (const a of AGENT_FILES) assert.ok(exists(dir, `.claude/agents/${a}.md`));
  assert.ok(exists(dir, '.claude/.ai-standards-manifest.json') && exists(dir, '.claude/.ai-standards-base/' + SKILL));
  assert.ok(!exists(dir, '.claude/CLAUDE.md') && !exists(dir, '.claude/settings.json') && !exists(dir, '.gemini'));
  assert.ok(out.includes(path.basename(dir) + '/.claude/'), out);
});

test('--global antigravity writes config/skills, config/rules/AGENTS.md and skills.json', () => {
  const dir = freshDir();
  const { status, out } = globalRun(dir, 'antigravity');
  assert.strictEqual(status, 0, out);
  assert.ok(exists(dir, '.gemini/config/skills/plan-review/SKILL.md'));
  assert.ok(read(dir, '.gemini/config/rules/AGENTS.md').includes('ai-standards:adapter:antigravity'));
  assert.ok(!exists(dir, '.gemini/config/AGENTS.md') && !exists(dir, '.agents'));
  assert.deepStrictEqual(JSON.parse(read(dir, '.gemini/config/skills.json')), { entries: [{ path: 'skills' }] });
  const m = JSON.parse(read(dir, '.gemini/config/.ai-standards-manifest.json'));
  assert.ok(m.files['AGENTS.md'] && !m.files['rules/AGENTS.md'], 'manifest keys stay logical');
  assert.ok(exists(dir, '.gemini/config/.ai-standards-base/rules/AGENTS.md'), 'snapshot uses the disk path');
});

test('--global preserves an existing skills.json (with BOM), adds the entry once', () => {
  const dir = freshDir();
  const file = path.join(dir, '.gemini/config/skills.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify({ version: 2, entries: [{ path: 'D:/mine', enabled: true }] }));
  globalRun(dir, 'antigravity');
  const first = fs.readFileSync(file, 'utf8');
  const json = JSON.parse(first.replace(/^\uFEFF/, ''));
  assert.strictEqual(json.version, 2);
  assert.deepStrictEqual(json.entries, [{ path: 'D:/mine', enabled: true }, { path: 'skills' }]);
  globalRun(dir, 'antigravity');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), first, 'idempotent');

  const bad = freshDir();
  fs.mkdirSync(path.join(bad, '.gemini/config'), { recursive: true });
  fs.writeFileSync(path.join(bad, '.gemini/config/skills.json'), '{ nope');
  const { status, out } = globalRun(bad, 'antigravity');
  assert.strictEqual(status, 0);
  assert.strictEqual(read(bad, '.gemini/config/skills.json'), '{ nope');
  assert.ok(out.includes('could not parse'), out);
});

test('--global keeps a pre-existing personal skill with a packaged name, writing a sidecar', () => {
  const dir = freshDir();
  const rel = '.claude/skills/plan-review/SKILL.md';
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), 'my personal plan-review\n');
  const { status, out } = globalRun(dir, 'claude');
  assert.strictEqual(status, 0, out);
  assert.strictEqual(read(dir, rel), 'my personal plan-review\n');
  assert.ok(exists(dir, rel + '.ai-standards-new'), out);
  assert.ok(exists(dir, '.claude/skills/git-branch-cleanup/SKILL.md'), 'other skills still installed');
});

test('--global antigravity: old rules/AGENTS.md matching a release is overwritten; appended local section is merged', () => {
  const released = releasedAgents();
  const old = freshDir();
  fs.mkdirSync(path.join(old, '.gemini/config/rules'), { recursive: true });
  fs.writeFileSync(path.join(old, '.gemini/config/rules/AGENTS.md'), released);
  const first = globalRun(old, 'antigravity');
  assert.strictEqual(first.status, 0, first.out);
  assert.ok(read(old, '.gemini/config/rules/AGENTS.md').includes('ai-standards:adapter:antigravity'), first.out);
  assert.ok(!exists(old, '.gemini/config/rules/AGENTS.md.ai-standards-new'));

  const edited = freshDir();
  fs.mkdirSync(path.join(edited, '.gemini/config/rules'), { recursive: true });
  fs.writeFileSync(path.join(edited, '.gemini/config/rules/AGENTS.md'), released.trimEnd() + '\n\n## Local rules\n- my personal rule\n');
  const second = globalRun(edited, 'antigravity');
  const merged = read(edited, '.gemini/config/rules/AGENTS.md');
  assert.ok(merged.includes('- my personal rule') && merged.includes('ai-standards:adapter:antigravity'), second.out);
  assert.ok(/1 merged/.test(second.out) && /inferred from release history/.test(second.out), second.out);
  assert.ok(read(edited, '.gemini/config/.ai-standards-backup/rules/AGENTS.md').includes('- my personal rule'));
});

test('--global reads agents from <base>/.ai-standards.json and skips the legacy .agents fingerprint', () => {
  const dir = freshDir();
  fs.writeFileSync(path.join(dir, '.ai-standards.json'), JSON.stringify({ agents: ['claude'] }));
  assert.strictEqual(run(['-g', '-t', dir]).status, 0);
  assert.ok(exists(dir, '.claude/skills') && !exists(dir, '.gemini'));

  const legacy = freshDir();
  fs.mkdirSync(path.join(legacy, '.agents/skills/plan-review'), { recursive: true });
  fs.writeFileSync(path.join(legacy, '.agents/skills/plan-review/SKILL.md'), 'old');
  assert.strictEqual(run(['-g', '-t', legacy]).status, 1);
});

test('--help documents --global', () => {
  const { out } = run(['--help']);
  for (const s of ['-g, --global', '~/.gemini/config/skills.json', '~/.claude/rules/ai-standards.md', 'override same-named project skills']) {
    assert.ok(out.includes(s), `help missing "${s}"`);
  }
});

test('web guidance preference persists for plain sync and preserves installed local edits', () => {
  const dir = freshDir();
  const configFile = path.join(dir, '.ai-standards.json');
  const webSkill = '.claude/skills/design-review/SKILL.md';
  const plain = ['--target', dir];
  const setup = ['--agent', 'claude', '--target', dir];
  assert.strictEqual(run([...setup, '--skip-web-guidance']).status, 0);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(configFile, 'utf8')), { agents: ['claude'], skipWebGuidance: true });
  assert.strictEqual(run(plain, { env: { npm_lifecycle_event: 'postinstall' } }).status, 0);
  assert.ok(!exists(dir, webSkill) && exists(dir, '.claude/skills/plan-review/SKILL.md'));
  fs.writeFileSync(configFile, JSON.stringify({ agents: ['claude'], skipWebGuidance: false, localSetting: 'keep' }));
  assert.strictEqual(run(plain).status, 0);
  fs.appendFileSync(path.join(dir, webSkill), '\nLocal design rule\n');
  const edited = read(dir, webSkill);
  assert.strictEqual(run([...setup, '--skip-web-guidance']).status, 0);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(configFile, 'utf8')), { agents: ['claude'], skipWebGuidance: true, localSetting: 'keep' });
  assert.strictEqual(read(dir, webSkill), edited);
  assert.ok(!exists(dir, webSkill + '.ai-standards-new'));
});

const node24 = 'data:text/javascript,' + encodeURIComponent("Object.defineProperty(process.versions, 'node', { value: '24.0.0' })");
const simulatedNode22 = 'data:text/javascript,' + encodeURIComponent("Object.defineProperty(process.versions, 'node', { value: '22.0.0' })");
// Builds a package tarball fixture; fields override the default manifest, entry=null omits the bin file.
function makeTarball(dir, file, { manifest = {}, entry = 'dist/mcp.js' } = {}) {
  const source = freshDir();
  fs.mkdirSync(path.join(source, 'package/dist'), { recursive: true });
  fs.writeFileSync(path.join(source, 'package/package.json'), JSON.stringify({
    name: '@acme/demo-tools', version: '1.0.0', bin: { 'demo-tools-mcp': './dist/mcp.js' }, exports: { './package.json': './package.json' }, ...manifest
  }));
  if (entry) fs.writeFileSync(path.join(source, 'package/dist/mcp.js'), 'export {};');
  const archive = spawnSync('tar', ['-czf', path.join(dir, file), '-C', source, 'package'], { encoding: 'utf8' });
  assert.strictEqual(archive.status, 0, archive.error?.message ?? archive.stderr);
}

test('--pack <name>=<tarball> requires explicit Claude project setup and a local artifact', () => {
  const dir = freshDir();
  const command = ['--target', dir, '--pack', 'demo=missing.tgz'];
  assert.match(run([...command, '--agent', 'codex']).out, /explicit Claude Code project setup/);
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  const missing = run([...command, '--agent', 'claude']);
  assert.strictEqual(missing.status, 1);
  assert.match(missing.out, /requires a \.tgz file/);
  assert.ok(!exists(dir, '.mcp.json') && !exists(dir, '.claude'));
});

test('--pack rejects incomplete tarballs and older Node before project writes', () => {
  for (const { manifest, entry, nodeArgs, error } of [
    { manifest: { bin: { other: './dist/mcp.js' } }, error: /bin entry ending in "-mcp"/ },
    { entry: null, error: /Cannot inspect package\/dist\/mcp\.js/ },
    { manifest: { engines: { node: '>=24' } }, nodeArgs: ['--import', simulatedNode22], error: /requires Node\.js 24 or later/ }
  ]) {
    const dir = freshDir();
    makeTarball(dir, 'candidate.tgz', { manifest, entry });
    const before = { 'package.json': '{"name":"fixture","version":"1.0.0"}\n', 'package-lock.json': '{"lockfileVersion":3}\n', '.mcp.json': '{"mcpServers":{}}\n' };
    for (const [file, content] of Object.entries(before)) fs.writeFileSync(path.join(dir, file), content);
    const rejected = run(['--agent', 'claude', '--target', dir, '--pack', 'demo=candidate.tgz', '--skip-web-guidance'], { nodeArgs });
    assert.strictEqual(rejected.status, 1);
    assert.match(rejected.out, error);
    for (const [file, content] of Object.entries(before)) assert.strictEqual(read(dir, file), content);
    for (const file of ['node_modules', '.ai-standards.json', '.claude']) assert.ok(!exists(dir, file));
  }
});

test('--pack registers an entry hoisted to the npm workspace root', () => {
  const root = freshDir();
  const dir = path.join(root, 'apps', 'site');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'review-workspace', private: true, workspaces: ['apps/*'] }));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'test-site', version: '1.0.0' }));
  makeTarball(dir, 'demo.tgz');
  const result = run(['-a', 'claude', '-t', dir, '--pack', 'demo=demo.tgz'], {
    nodeArgs: ['--import', node24],
    env: { npm_config_cache: path.join(root, '.npm-cache'), npm_config_install_strategy: 'hoisted', npm_config_offline: 'true' }
  });
  assert.strictEqual(result.status, 0, result.out);
  const server = JSON.parse(read(dir, '.mcp.json')).mcpServers['demo-tools'];
  assert.deepStrictEqual(server, { command: 'node', args: ['../../node_modules/@acme/demo-tools/dist/mcp.js'] });
  assert.ok(exists(dir, server.args[0]));
  assert.ok(exists(root, 'package-lock.json'));
});

test('Pi installs skills only: project .pi/skills and global .pi/agent/skills', () => {
  const dir = freshDir();
  const project = run(['--agent', 'pi', '--target', dir]);
  assert.strictEqual(project.status, 0, project.out);
  assert.ok(exists(dir, '.pi/skills/plan-review/SKILL.md'));
  assert.ok(!exists(dir, 'AGENTS.md') && !exists(dir, '.pi/AGENTS.md') && !exists(dir, '.pi/rules'), 'no rules file is written');
  assert.ok(JSON.parse(read(dir, '.pi/.ai-standards-manifest.json')).skills.includes('plan-review'));
  const base = freshDir();
  const global = run(['--agent', 'pi', '--global', '--target', base]);
  assert.strictEqual(global.status, 0, global.out);
  assert.ok(exists(base, '.pi/agent/skills/plan-review/SKILL.md'));
  assert.ok(!exists(base, '.pi/agent/AGENTS.md'));
});

test('--pack standards matches the default sync, including the global install', () => {
  const base = freshDir();
  const result = run(['--agent', 'claude', '--global', '--pack', 'standards', '--target', base]);
  assert.strictEqual(result.status, 0, result.out);
  assert.ok(exists(base, '.claude/skills/plan-review/SKILL.md'));
  assert.ok(exists(base, '.claude/rules/ai-standards.md'));
});

test('--pack validates names and tarball arguments before writing', () => {
  const dir = freshDir();
  const base = ['--agent', 'claude', '--target', dir];
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  for (const [pack, error] of [
    ['Bad_Name=a.tgz', /Invalid pack name "Bad_Name"/],
    ['standards=a.tgz', /standards pack takes no tarball/],
    ['demo', /--pack demo needs a tarball: --pack demo=<file\.tgz>/],
    ['demo=missing.tgz', /--pack demo requires a \.tgz file/],
    ['constructor=missing.tgz', /--pack constructor requires a \.tgz file/]
  ]) {
    const result = run([...base, '--pack', pack]);
    assert.strictEqual(result.status, 1, pack);
    assert.match(result.out, error);
  }
  assert.ok(!exists(dir, '.mcp.json') && !exists(dir, '.claude') && !exists(dir, '.ai-standards.json'));
  const global = run(['--agent', 'claude', '--global', '--target', dir, '--pack', 'demo=h.tgz']);
  assert.match(global.out, /explicit Claude Code project setup/);
});

test('--pack <name>=<tarball> registers the package MCP server and keeps other entries', () => {
  const root = freshDir();
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'pack-site', version: '1.0.0' }));
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
  makeTarball(root, 'demo.tgz');
  const result = run(['-a', 'claude', '-t', root, '--pack', 'demo=demo.tgz', '--skip-web-guidance'], {
    nodeArgs: ['--import', node24],
    env: { npm_config_cache: path.join(root, '.npm-cache'), npm_config_offline: 'true' }
  });
  assert.strictEqual(result.status, 0, result.out);
  const servers = JSON.parse(read(root, '.mcp.json')).mcpServers;
  assert.deepStrictEqual(servers['demo-tools'], { command: 'node', args: ['node_modules/@acme/demo-tools/dist/mcp.js'] });
  assert.deepStrictEqual(servers.other, { command: 'x' });
  assert.ok(exists(root, servers['demo-tools'].args[0]));
});

let failed = 0;
console.log('Starting CLI tests...');
try {
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`  PASS ${name}`);
    } catch (error) {
      failed++;
      console.error(`  FAIL ${name}: ${error.message}`);
    }
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(`${tests.length - failed}/${tests.length} passed.`);
process.exit(failed ? 1 : 0);
