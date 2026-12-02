// Unit tests for the decision-models registry and check.mjs. Hermetic: no network, no key, no real usage log.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = mkdtempSync(join(tmpdir(), 'decision-models-'));
const log = join(tmp, 'decision-log.jsonl');
process.env.DECISION_LOG = log; // sysone reads this at load time
const scripts = fileURLToPath(new URL('../skills/decision-models/scripts/', import.meta.url));
const { MODELS, ALIASES, DEFAULT, entry, modelId, loadRegistry, decide, decidePanel, requiredModels, noul } = await import(new URL('../skills/decision-models/scripts/sysone.mjs', import.meta.url));
const { cmpVersion, candidateVersions, versionOf, probe, checkModels, scanText, scanDir } = await import(new URL('../skills/decision-models/scripts/check.mjs', import.meta.url));

const envWithoutKey = () => { const env = { ...process.env, DECISION_LOG: 'off' }; delete env.OPENROUTER_API_KEY; return env; };

test('registry: default and aliases point at real keys', () => {
  assert.ok(MODELS[DEFAULT]);
  for (const target of Object.values(ALIASES)) assert.ok(MODELS[target]);
  assert.equal(MODELS.pplx, undefined); // aliases are not duplicated into MODELS
});

test('registry: every family template matches its own id', () => {
  assert.ok(Object.values(MODELS).some((m) => m.family), 'no model has a family template');
  for (const [k, m] of Object.entries(MODELS)) if (m.family) {
    const [pre, post] = m.family.split('{v}');
    assert.ok(m.id.startsWith(pre) && m.id.endsWith(post), k);
  }
});

test('entry resolves key, alias, and full id', () => {
  assert.equal(entry('decider'), MODELS.decider);
  assert.equal(entry('pplx'), MODELS.decider);
  assert.equal(entry(MODELS.drex.id), MODELS.drex);
  assert.equal(entry('nope/x'), undefined);
  assert.equal(modelId('nope/x'), 'nope/x');
});

test('primary overrides keep distinct required routes and free v1.3 stays advisory', () => {
  assert.deepEqual(requiredModels(), ['decider', 'drex']);
  assert.deepEqual(requiredModels('pplx'), ['pplx', 'drex']);
  assert.deepEqual(requiredModels(MODELS.drex.id), [MODELS.drex.id, 'decider']);
  assert.deepEqual(requiredModels(MODELS.decider13.id), ['decider', 'drex']);
});

test('decidePanel uses identical questions, preserves disagreement, and bounds the free advisory', async (t) => {
  const fetch = globalThis.fetch;
  const key = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'test';
  t.after(() => {
    globalThis.fetch = fetch;
    if (key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = key;
  });
  const requests = [];
  const questions = { q: noul('Did the tests pass?') };
  let fail;
  let freeCost = 0;
  globalThis.fetch = async (_url, { body }) => {
    const request = JSON.parse(body);
    requests.push(request);
    if (request.model === fail) return new Response('details redacted', { status: 429 });
    return new Response(JSON.stringify({
      model: request.model,
      answers: { q: { type: 'noul', noul: request.model === MODELS.drex.id ? 0.2 : 0.9 } },
      usage: { cost: request.model === MODELS.decider13.id ? freeCost : 0.001 },
    }));
  };
  const evaluate = () => decidePanel(undefined, { tests: 'pass' }, questions, { log: false });
  const result = await evaluate();
  assert.deepEqual(requests.map(({ model }) => model), [MODELS.decider.id, MODELS.drex.id, MODELS.decider13.id]);
  for (const { state, questions: received, provider } of requests) {
    assert.deepEqual(state, { tests: 'pass' });
    assert.deepEqual(received, questions);
    assert.equal(provider.data_collection, 'deny');
    assert.equal(provider.zdr, true);
  }
  assert.deepEqual(requests[2].provider.max_price, { prompt: 0, completion: 0, request: 0, image: 0 });
  assert.deepEqual(result.required.map(({ response }) => response.answers.q.noul), [0.9, 0.2]);
  assert.equal(result.advisory.response.usage.cost, 0);
  freeCost = 1;
  assert.equal((await evaluate()).advisory.unavailable, true);
  fail = MODELS.decider13.id;
  assert.equal((await evaluate()).advisory.unavailable, true);
  fail = MODELS.drex.id;
  await assert.rejects(evaluate(), (error) => error.status === 429 && !error.message.includes('details redacted'));
});

test('Drex chunk replies cannot replace answers from other chunks', async (t) => {
  const fetch = globalThis.fetch;
  const key = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'test';
  t.after(() => {
    globalThis.fetch = fetch;
    if (key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = key;
  });
  const questions = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`q${i}`, noul(`Did check ${i} pass?`)]));
  globalThis.fetch = async (_url, { body }) => {
    const { model, questions: chunk } = JSON.parse(body);
    const answers = Object.fromEntries(Object.keys(chunk).map((id) => [id, { type: 'noul', noul: 0.9 }]));
    if (Object.hasOwn(chunk, 'q16')) answers.q0 = { type: 'noul', noul: 0.1 };
    return new Response(JSON.stringify({ model, answers }));
  };
  const { answers } = await decide('drex', {}, questions, { log: false });
  assert.equal(answers.q0.noul, 0.9);
  assert.equal(answers.q16.noul, 0.9);
});

test('loadRegistry names the file when JSON is broken', () => {
  const bad = join(tmp, 'bad-models.json');
  writeFileSync(bad, '{ not json');
  assert.throws(() => loadRegistry(bad), (e) => e.message.startsWith(`Cannot load decision model registry ${bad}:`));
});

test('guard hook fails open when models.json is broken', () => {
  const skill = join(tmp, 'broken-skill');
  cpSync(scripts, join(skill, 'scripts'), { recursive: true });
  writeFileSync(join(skill, 'models.json'), '{ not json');
  const out = spawnSync(process.execPath, [join(skill, 'scripts', 'guard-hook.mjs')], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'rm -rf src' }, cwd: tmp }),
    env: envWithoutKey(), encoding: 'utf8',
  });
  assert.equal(out.status, 0, out.stderr);
  assert.doesNotMatch(out.stdout, /permissionDecision/);
});

test('wide audit rejects blocked and external plan files before sending evidence', () => {
  const root = join(tmp, 'audit-project');
  mkdirSync(root);
  writeFileSync(join(root, '.env.local'), 'fake fixture');
  writeFileSync(join(tmp, 'external.md'), 'fake fixture');
  for (const plan of ['.env.local', '../external.md']) {
    const checks = join(root, 'checks.json');
    writeFileSync(checks, JSON.stringify({ root, plan, wide_globs: [], claims: [] }));
    const result = spawnSync(process.execPath, [join(scripts, 'audit.mjs'), '--mode', 'wide', '--checks', checks],
      { env: envWithoutKey(), encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Plan must be an allowed evidence file in the project/);
  }
});

test('decide attaches HTTP status and logs the served snapshot', async (t) => {
  const realFetch = globalThis.fetch, realKey = process.env.OPENROUTER_API_KEY;
  t.after(() => { globalThis.fetch = realFetch; if (realKey === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = realKey; });
  process.env.OPENROUTER_API_KEY = 'test';
  const replies = [
    new Response('No endpoints found', { status: 404 }),
    new Response(JSON.stringify({ model: 'liquid/d1.2-20261116', answers: {}, usage: {} }), { status: 200 }),
  ];
  globalThis.fetch = async () => replies.shift();
  const q = { q: noul('Is this a test?') };
  await assert.rejects(decide('d1', 's', q), (e) => e.status === 404);
  await decide('d1', 's', q);
  assert.match(readFileSync(log, 'utf8'), /"served":"liquid\/d1\.2-20261116"/);
});

test('cmpVersion is numeric', () => {
  assert.ok(cmpVersion('1.10', '1.9') > 0);
  assert.equal(cmpVersion('1', '1.0'), 0);
  assert.ok(cmpVersion('1.2', '2') < 0);
});

test('candidateVersions', () => {
  assert.deepEqual(candidateVersions('1.2'), ['1.3', '1.4', '2', '2.0']);
  assert.deepEqual(candidateVersions('1'), ['1.1', '2']);
  assert.deepEqual(candidateVersions('1.14'), ['1.15', '1.16', '2', '2.0']);
});

test('familyRegex and versionOf', () => {
  assert.equal(versionOf('liquid/d1.1', 'liquid/d{v}'), '1.1');
  assert.equal(versionOf('liquid/d1-ultra', 'liquid/d{v}'), null);
  assert.equal(versionOf('perplexity/pplx-decider-v1.2-20261016', 'perplexity/pplx-decider-v{v}'), '1.2');
  assert.equal(versionOf('typesafe/jev-router', 'typesafe/jev-{v}'), null);
  assert.equal(versionOf('liquid/d1.2-ultra', 'liquid/d{v}'), null); // no backtracking to "1"
});

test('scanText does not backtrack to a shorter version', () => {
  assert.deepEqual(scanText('perplexity/pplx-decider-v1.2-preview\ntypesafe/jev-1.14b'), []);
});

test('probe uses a short timeout so an outage cannot hang the check', async () => {
  let opts;
  await probe('x', async (id, state, questions, o) => { opts = o; return { model: 'x-1' }; });
  assert.ok(opts.timeoutMs <= 15000, `timeoutMs ${opts.timeoutMs}`);
});

test('CLI groups many repeat hits quickly', () => {
  const [pre, post] = MODELS.d1.family.split('{v}');
  const root = mkdtempSync(join(tmp, 'scan-'));
  writeFileSync(join(root, 'results.json'), `"${pre}0.9${post}",\n`.repeat(65000)); // ~1 MB, under the size cap
  const t0 = Date.now();
  const out = spawnSync(process.execPath, [join(scripts, 'check.mjs'), '--scan', root], { env: envWithoutKey(), encoding: 'utf8' });
  assert.match(out.stdout, /results\.json:1 \(\+64999 more\)/);
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`); // was ~17 s when grouping copied arrays
});

test('CLI runs when started through a linked folder', () => {
  const link = join(tmp, 'linked-scripts');
  symlinkSync(scripts, link, 'junction'); // junction needs no admin rights on Windows; a dir symlink elsewhere
  const out = spawnSync(process.execPath, [join(link, 'check.mjs'), '--scan', tmp], { env: envWithoutKey(), encoding: 'utf8' });
  assert.match(out.stdout, /no OPENROUTER_API_KEY: skipping probes/);
});

test('probe classifies responses', async () => {
  const ok = async () => ({ model: 'liquid/d1.2-20261116', answers: {} });
  const fail = (status, msg) => async () => { const e = new Error(msg); e.status = status; throw e; };
  assert.deepEqual(await probe('liquid/d1.2', ok), { id: 'liquid/d1.2', status: 'live', served: 'liquid/d1.2-20261116' });
  assert.equal((await probe('x', fail(404, 'No endpoints found for x'))).status, 'listed');
  assert.equal((await probe('x', fail(400, 'Model x does not exist'))).status, 'absent');
  assert.equal((await probe('x', fail(429, 'rate limited'))).status, 'error');
  assert.equal((await probe('x', fail(400, 'bad questions'))).status, 'error');
  assert.equal((await probe('x', async () => { throw new TypeError('fetch failed'); })).status, 'error');
});

test('checkModels reports only live/listed newer candidates', async () => {
  const live = new Set(['liquid/d1.1', 'liquid/d1.2']);
  const fake = async (id) => { if (live.has(id)) return { model: id + '-x' }; const e = new Error(`Model ${id} does not exist`); e.status = 400; throw e; };
  const [r] = await checkModels({ d1: { id: 'liquid/d1.1', family: 'liquid/d{v}' } }, [], fake);
  assert.deepEqual(r.newer.map((p) => p.id), ['liquid/d1.2']);
});

test('scanText finds versioned ids and ignores lookalikes', () => {
  const text = 'a "liquid/d1.1" b\nliquid/d1-ultra\nuse perplexity/pplx-decider-v1.2.\ntypesafe/jev-router\nbaseten/mammoth-1-20261001\nliquid/d1.2-ultra\nliquid/d1.3-ultra-preview';
  assert.deepEqual(scanText(text).map((h) => [h.line, h.key, h.version]),
    [[1, 'd1', '1.1'], [2, 'ultra13', '1'], [3, 'decider', '1.2'], [5, 'mammoth', '1'], [6, 'ultra13', '1.2']]);
});

// A tree where every file mentions an id, but only src/a.ts may be read.
function scanTree(id) {
  const root = mkdtempSync(join(tmp, 'scan-'));
  const put = (rel, body = `model: "${id}"\n`) => { mkdirSync(join(root, rel, '..'), { recursive: true }); writeFileSync(join(root, rel), body); };
  put('src/a.ts');
  for (const rel of ['node_modules/x/index.js', '.git/config', 'package-lock.json', '.env', 'dist/out.js', 'data.db',
    'target/debug/build.rs', '__pycache__/a.pyc', '.venv/lib/site.py']) put(rel);
  put('big.json', `${'x'.repeat(1_100_000)}\n"${id}"\n`);
  return root;
}

test('scanDir skips node_modules, .git, lockfiles, .env, build output, binaries, and files over 1 MB', () => {
  const root = scanTree('liquid/d1.1');
  assert.deepEqual(scanDir(root).map((h) => h.file.replaceAll('\\', '/')), ['src/a.ts']);
});

test('CLI without a key still scans', () => {
  const root = scanTree(MODELS.d1.id); // read from the registry so a version bump keeps this green
  const checkPath = join(scripts, 'check.mjs');
  const out = spawnSync(process.execPath, [checkPath, '--scan', root], { env: envWithoutKey(), encoding: 'utf8' });
  assert.match(out.stdout, /no OPENROUTER_API_KEY: skipping probes/);
  assert.equal(out.status, 0, out.stdout + out.stderr);
});

test('CLI reports an outdated id and exits 1', () => {
  const [pre, post] = MODELS.d1.family.split('{v}');
  const root = scanTree(`${pre}0.9${post}`);
  const out = spawnSync(process.execPath, [join(scripts, 'check.mjs'), '--scan', root], { env: envWithoutKey(), encoding: 'utf8' });
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  assert.match(out.stdout, new RegExp(`src[\\\\/]a\\.ts:1 +${reEsc(`${pre}0.9${post}`)} +-> ${reEsc(MODELS.d1.id)}`));
  assert.equal(out.status, 1);
});

test('CLI collapses repeated hits of one id in one file', () => {
  const [pre, post] = MODELS.d1.family.split('{v}');
  const old = `${pre}0.9${post}`;
  const root = mkdtempSync(join(tmp, 'scan-'));
  writeFileSync(join(root, 'results.json'), `"${old}"\n"${old}"\n"${old}"\n`);
  const out = spawnSync(process.execPath, [join(scripts, 'check.mjs'), '--scan', root], { env: envWithoutKey(), encoding: 'utf8' });
  assert.match(out.stdout, /results\.json:1 \(\+2 more\)/);
  assert.equal(out.stdout.split('\n').filter((l) => l.includes(old)).length, 1);
});
