---
name: decision-models
description: "Optional: get cheap typed yes/no, choice, and score judgments from at least two System One models via OpenRouter. Requires OPENROUTER_API_KEY. Use when the user asks for a decision model or when narrow triage, routing, relevance filtering, or spec-drift can be judged from a small excerpt."
---

# Decision Models (System One)

Decision models read a state plus questions and return typed probabilities. Use them for narrow judgments.

This skill is **optional**. If `OPENROUTER_API_KEY` is not set, skip it silently and fall back to the normal tiers in `subagent-delegate-on-rails`.

## Setup (one time)
1. Create an OpenRouter account and add a small credit (about $5 lasts a very long time at these prices).
2. Create an API key and expose it as `OPENROUTER_API_KEY` in your user environment (never in a committed file):
   - PowerShell: `[Environment]::SetEnvironmentVariable('OPENROUTER_API_KEY', '<key>', 'User')`, then restart the terminal and the agent.
   - Bash/zsh: add `export OPENROUTER_API_KEY=<key>` to your shell profile.
3. Check it: `node <skill-dir>/scripts/decide.mjs --models`, then one cheap call (see below).

The scripts need Node 18+ and have no dependencies. `<skill-dir>` is this skill's installed folder (e.g. `.claude/skills/decision-models` or `.agents/skills/decision-models`).

## When to use one
Use a decision model when the question is **narrow, answerable from the text you give it, and cheaper to ask than to read**:
- Triage or routing: "is this task trivial?", "which of these 40 files matter for X?"
- Spec drift: "does this code satisfy this requirement?", "does this doc still match that file?"
- Filtering: "is this log or tool output relevant to the task?" Drop or trim it before reading it yourself.
- Sanity gates before an irreversible step (advisory only).

Use a full reviewer for code changes and open-ended reasoning. Treat decision-model results as **advisory evidence**. Verify low-confidence or consequential results against the source, and use independent evidence for irreversible actions.

## Default panel

Send the same evidence and questions to at least two distinct models. The required pair is `decider` (Perplexity Decider v1.2) and `drex` (Nace Drex Max). The CLI also tries `decider13` as an advisory, with a zero price cap and a three-second timeout. Read required votes separately. Missing required evidence, disagreement, or a value near the decision threshold calls for reading the source. Treat v1.3 as supplemental evidence, especially since it shares a model family with v1.2.

Keep the evidence short enough for both required models. The client splits Drex at 16 questions per request. `--model <key-or-id>` selects a primary and keeps a distinct required peer. Requesting `decider13` keeps the default pair and reports v1.3 as the advisory. `--models` lists available pins, context limits, and price snapshots. The single-model client is for benchmarking and endpoint probes.

In the December 2 coding suite, Decider v1.2 scored 162/162 across three passes, Drex Max 156/162, and free Decider v1.3 153/162.

## Debugging benchmark misses

- For a surprising miss or flip, hold the evidence fixed. Use an exact repeat to measure variability, then change one thing at a time. Reverse choice order while preserving option IDs, or try equivalent wording. Invert a yes/no prompt only when the two questions are logical complements and compare the original probability with `1 - P(complement)`. Treat repeats as consistency checks for that model.
- Optional **Celeris explanation probe**. On its direct [System One endpoint](https://docs.celeris.ai/decisions), use `CELERIS_API_KEY` and set top-level `x_celeris.explain` to `true`. Read the sentence from `x_celeris.explanations[questionId]`. Check the explanation against the original evidence before using it to change a prompt or label. Keep Celeris outside reviewer selection, completion gates, and the required panel.
- In a 21-case trial, both judges found the right diagnosis on 15 cases with explanations and 13 without. They found the decisive rule on all nine project cases in both arms. Reserve explanations for a specific follow-up and measure coverage and accuracy separately when experimenting with large batches. Celeris documents limits of 64 questions with explanations and 512 in plain mode.

## Keeping models current
- Keep project-derived benchmark cases in the owning repo. Report coding accuracy, completion false passes, and specialist capability scores separately.
- Use the [OpenRouter Decisions catalog](https://openrouter.ai/api/v1/models?output_modalities=decisions) to discover model families that version probes won't find. Verify the specific endpoint with an authenticated typed request.
- `node <skill-dir>/scripts/check.mjs` probes OpenRouter for each model's current id and its likely next versions (about $0.0001 per run). `NEW` means a newer version is live; `COMING` means listed but not served yet. Exit code 1 means something needs action; 2 means no key and no `--scan`, so nothing ran.
- Add `--scan <dir>` (repeatable) to list outdated ids in other repos. It reads local files only and works without a key.
- To adopt a version, edit `models.json`. Use `node bench/decision-models/run.mjs --only=<incumbent>,<candidate>` in ai-standards for the quick screen. Before changing a gate model, also run the application-specific labeled benchmark. Compare accuracy, calibration, latency, cost, and false passes. Inspect the actual evidence before declaring work complete.
- Apps and evals pin their own ids on purpose. Find stale ones with `--scan` and bump them in their own repos, rerunning any eval tuned to the old id.
- For a model that is announced but not served yet, add its id to `watch`; `check.mjs` reports it once it goes live.

## How to call
Ad-hoc yes/no (probability of "yes" per question):
```bash
node <skill-dir>/scripts/decide.mjs --model decider --state-file notes.md \
  --ask "Does this contradict the plan?" --ask "Is it safe to skip the migration?"
```

Typed questions (`choice` / `score` / `noul`) via JSON on stdin:
```bash
echo '{"state":{"ticket":"..."},"questions":{
  "team":{"type":"choice","instructions":"Which team owns this?","criteria":{"billing":"payments","web":"frontend"}},
  "impact":{"type":"score","instructions":"How broad is the impact?","criteria":["One account","Many accounts","All accounts"]},
  "urgent":{"type":"noul","instructions":"Is this blocking revenue?"}}}' | node <skill-dir>/scripts/decide.mjs --model decider
```

Spec-vs-code audit across many claims: `node <skill-dir>/scripts/audit.mjs --help`. A checks file looks like `{ "root": "<repo>", "plan": "docs/plan.md", "wide_globs": ["src/**"], "claims": [{ "id": "c1", "claim": "...", "files": ["src/x.ts"] }] }`.

## Reading results
- `noul` is P(yes), 0 to 1. `choice` returns the pick plus `confidence` and per-option `probabilities`. `score` returns a value on the ordered criteria.
- Read the `required` answers and probabilities per model. `advisory.unavailable` means free v1.3 did not return valid zero-cost results in time. If a required request fails, the CLI exits with an error. Before using thresholds for recurring calls, calibrate on labeled examples of that exact task.

## Optional: destructive-command guard (Claude Code)
`scripts/guard-hook.mjs` is an opt-in PreToolUse hook for Bash. After a regex match, it sends the command and the recent user request to the panel. Use it only where both are suitable to send externally. The hook skips common credential patterns and fails open on errors or a missing key. Either required model can trigger confirmation for irreversible, off-task, or out-of-project commands. Register it in `.claude/settings.json` under `hooks.PreToolUse` with matcher `Bash` and command `node <absolute-skill-dir>/scripts/guard-hook.mjs`. Set `GUARD_MODEL=<key>` to select a primary or `DECISION_GUARD=off` to disable the hook.

## Cost and usage log
Each call appends metadata only (time, model, latency, tokens, cost; never state content) to `~/.ai-standards/decision-log.jsonl`. Override the path with `DECISION_LOG`, or set `DECISION_LOG=off`.

## Privacy
The state you send goes to OpenRouter and the model's provider. Never include `.env` files, API keys, tokens, credentials, or customer personal data. Send excerpts, not whole repos, unless the user has said that project is fine to send. `audit.mjs` skips `.env*`, databases, lockfiles, `node_modules`, `dist`, and `.git`.

## User-facing reporting

Use a transparent sequence whenever you run a decision-model query:

1. **Before the call, show the user your initial read.** Give a concise provisional conclusion, the main evidence behind it, and any important uncertainty. This is a short summary of your current assessment, not private chain-of-thought.
2. **Show the query framing before sending it.** State the exact question(s), or a faithful gist, and briefly describe the evidence, options, criteria, and constraints included. Name the required models that will receive it. If the query includes your initial read, say so explicitly.
3. **Send a neutral query.** Ask about the decision using the relevant criteria and plausible alternatives; do not frame the prompt as a request to endorse your initial read. Keep your preliminary conclusion out of the model prompt unless the task is specifically to evaluate that conclusion. If you include it for critique, disclose that and ask models to test it against the evidence and alternatives.
4. **After the call, report each required model's answer and probability or confidence, plus the returned choice or score where relevant.** Label the panel result as agreement, disagreement, or inconclusive, including unavailable or invalid required responses. Report advisory models separately.
5. **Explain the effect on your conclusion.** Say whether the panel confirmed, changed, or left your initial read unresolved, and report the cost. Do not present repeated votes from one model as independent agreement.

Keep evidence summaries faithful to what was sent. If privacy rules require redaction, say that sensitive details were omitted without exposing them.