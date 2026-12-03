# Branch Notes: feat/decision-model-catalog-refresh

## 1. Discoveries & Deviations
- Require Decider v1.2 and non-finance Drex Max by default. Keep free Decider v1.3 advisory with a zero price cap.
- Record expanded benchmark aggregates. Keep the project-derived cases and full reports in the private Harness repository.
- Add candidate keys without changing existing aliases. Use Bison's conservative 32,768-token context until its model-page and endpoint figures agree.

## 2. Blockers & Risks (4a)
- Required provider failures stop the CLI and audit judgment. The opted-in command guard retains its fail-open behavior.

## 3. Quick Wins (4b)
- Report false passes and holds on synthetic completion cases in the public quick screen.
- Test duplicate aliases, disagreement, unavailable free routes, and zero-cost enforcement at the request boundary.

## 4. Deferred Items (4c)
- Calibrate each recurring application gate against its own labeled data.
