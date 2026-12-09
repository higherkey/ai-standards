# Branch Notes: docs/decision-model-reporting

> **Status:** in-review (PR #44) · **Next:** Review PR feedback · **Updated:** 2026-12-08

## 1. Discoveries & Deviations
- The skill already asked for per-model votes, evidence, disagreement, and cost; it lacked a required pre-query read and query-framing disclosure.
- Skill sources sync from `skills/`; no generated skill copy needs updating.

## 2. Blockers & Risks (4a)
- Local executor unavailable (`exec_command` setup refresh fails; Node REPL reports no usable `CODEX_CLI_PATH`). This is documentation-only; no runtime test applies.

## 3. Quick Wins (4b)
- Require a neutral query, separate the preliminary read from the prompt, and disclose when the prompt evaluates that read.

## 4. Deferred Items (4c)
- None.
