// Shared OpenRouter Decisions API client (Node 18+, no dependencies).
// POST https://openrouter.ai/api/alpha/decisions   Authorization: Bearer $OPENROUTER_API_KEY
// Body: { model, state, questions: { name: { type, instructions, criteria? } } }
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Usage log lives outside the project so it is never committed. Override with DECISION_LOG, or set it to "off".
const LOG_FILE = process.env.DECISION_LOG ?? join(homedir(), ".ai-standards", "decision-log.jsonl");
const ENDPOINT = process.env.OPENROUTER_DECISIONS_URL ?? "https://openrouter.ai/api/alpha/decisions";

// Short names -> OpenRouter ids live in ../models.json (shared by every script, the bench, and other repos).
// price = USD per million input tokens (output is free); ctx = context in tokens; aa = AA Decision Index v2.1;
// family = the id with its version replaced by {v}, used by check.mjs to probe for newer versions.
export function loadRegistry(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch (e) { throw new Error(`Cannot load decision model registry ${path instanceof URL ? fileURLToPath(path) : path}: ${e.message}`); }
}
const REGISTRY = loadRegistry(new URL("../models.json", import.meta.url));
export const { models: MODELS, aliases: ALIASES = {}, default: DEFAULT, peer: PEER, advisory: ADVISORY, watch: WATCH = [], verified: VERIFIED } = REGISTRY;

export const noul = (instructions, criteria) => ({ type: "noul", instructions, ...(criteria && { criteria }) });
export const choice = (instructions, criteria) => ({ type: "choice", instructions, criteria });
export const score = (instructions, criteria) => ({ type: "score", instructions, criteria });

// Look up a model by short name, alias, or full OpenRouter id.
export function entry(name) {
  return MODELS[name] ?? MODELS[ALIASES[name]] ?? Object.values(MODELS).find((m) => m.id === name);
}
export function modelId(name) { return entry(name)?.id ?? name; }

export function requiredModels(primary = DEFAULT) {
  const selected = modelId(primary);
  if (selected === modelId(ADVISORY)) return [DEFAULT, PEER];
  return [primary, selected === modelId(PEER) ? DEFAULT : PEER];
}

export async function decidePanel(primary, state, questions, opts = {}) {
  const probability = (x) => typeof x === "number" && x >= 0 && x <= 1;
  const serializedState = JSON.stringify(state);
  const evidence = serializedState === undefined ? undefined : JSON.parse(serializedState);
  const batch = JSON.parse(JSON.stringify(questions));
  const controller = new AbortController();
  const ask = async (model, timeoutMs) => {
    const response = await decide(model, evidence, batch, { ...opts, timeoutMs, privateRouting: true, panelSignal: controller.signal });
    if (typeof response.model !== "string" || !response.model.trim()) throw new Error(`${modelId(model)} omitted the served model ID`);
    for (const [id, question] of Object.entries(batch)) {
      const answer = Object.hasOwn(response.answers ?? {}, id) ? response.answers[id] : undefined;
      const valid = answer?.type === question.type && (
        (question.type === "noul" && probability(answer.noul)) ||
        (question.type === "choice" && Object.hasOwn(question.criteria ?? {}, answer.choice) && probability(answer.confidence) &&
          Object.keys(question.criteria).every((key) => probability(answer.probabilities?.[key]))) ||
        (question.type === "score" && Array.isArray(question.criteria) && Number.isFinite(answer.score) &&
          answer.score >= 0 && answer.score <= question.criteria.length - 1 &&
          question.criteria.every((_, i) => probability(answer.probabilities?.[i]))));
      if (!valid) throw new Error(`${modelId(model)} returned no valid answer for ${id}`);
    }
    return { requested: modelId(model), response };
  };
  const [required, advisory] = await Promise.all([
    Promise.all(requiredModels(primary).map((model) => ask(model, opts.timeoutMs))),
    ask(ADVISORY, Math.min(opts.timeoutMs ?? 3000, 3000)).catch(() => ({ requested: modelId(ADVISORY), unavailable: true })),
  ]).catch((error) => {
    controller.abort();
    throw error;
  });
  if (new Set(required.map(({ response }) => response.model)).size !== required.length) {
    throw new Error("Required decision routes returned the same served model");
  }
  return { required, advisory };
}

export async function decide(model, state, questions, opts = {}) {
  // Some models cap questions per call; split, then merge answers and usage.
  const maxQ = entry(model)?.maxQ, keys = Object.keys(questions);
  if (!maxQ || keys.length <= maxQ) return decideOnce(model, state, questions, opts);
  const parts = [];
  const answers = [];
  for (let i = 0; i < keys.length; i += maxQ) {
    const chunk = keys.slice(i, i + maxQ);
    const part = await decideOnce(model, state, Object.fromEntries(chunk.map((k) => [k, questions[k]])), opts);
    if (parts.length && part.model !== parts[0].model) throw new Error(`${modelId(model)} changed served model within the batch`);
    parts.push(part);
    for (const k of chunk) {
      if (Object.hasOwn(part.answers ?? {}, k)) answers.push([k, part.answers[k]]);
    }
  }
  const sum = (f) => parts.reduce((n, p) => n + (p.usage?.[f] ?? 0), 0);
  return { ...parts[0], answers: Object.fromEntries(answers),
    usage: { ...parts[0].usage, input_tokens: sum("input_tokens"), cost: sum("cost") },
    _latencyMs: parts.reduce((n, p) => n + p._latencyMs, 0), _calls: parts.length };
}

async function decideOnce(model, state, questions, { timeoutMs = 60000, log = true, tag, privateRouting = false, panelSignal } = {}) {
  panelSignal?.throwIfAborted();
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is not set");
  const id = modelId(model);
  const free = id.endsWith(":free");
  const provider = {
    ...(privateRouting && { data_collection: "deny", zdr: true }),
    ...(free && { max_price: { prompt: 0, completion: 0, request: 0, image: 0 } }),
  };
  const t0 = performance.now();
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: id, state, questions, ...((privateRouting || free) && { provider }) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${id}: HTTP ${res.status}${privateRouting ? "" : " " + text.slice(0, 400)}`), { status: res.status });
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`${id} returned malformed JSON`); }
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error(`${id} returned an invalid response object`);
  json._latencyMs = Math.round(performance.now() - t0);
  if (log) logCall({ tag, model: id, served: json.model, ms: json._latencyMs, tokens: json.usage?.input_tokens, cost: json.usage?.cost, q: Object.keys(questions).length });
  if (free && json.usage?.cost !== 0) throw new Error(`${id} did not report zero cost`);
  return json;
}

// Append-only usage log (no state/content, just metadata) so thresholds and spend can be tuned later.
export function logCall(entry) {
  if (LOG_FILE === "off") return;
  try {
    mkdirSync(dirname(LOG_FILE), { recursive: true });
    appendFileSync(LOG_FILE, JSON.stringify({ t: new Date().toISOString(), ...entry }) + "\n");
  } catch {}
}
