# Branch Notes: feat/installer-packs

## 1. Discoveries & Deviations
- Added a Codex target (project and global layouts; project skills share one install record with Antigravity) and `--skip-web-guidance`.
- Added `--pack`. `standards` is the default rules-and-skills sync. `--pack <name>=<file.tgz>` installs a project-local npm tarball and registers its MCP server in `.mcp.json`. The server name and entry file come from the package's `bin` entry ending in `-mcp`, so no package is hardcoded here. `<name>` is only a label.
- Added a Pi target, skills only: `.pi/skills/` for projects and `~/.pi/agent/skills/` globally (paths from the Pi docs).
- Test runs need `tar` to be bsdtar (Windows `tar.exe`). Git Bash's GNU tar treats `C:` as a host and fails two tests, so run `npm test` from PowerShell on Windows.

## 2. Blockers & Risks (4a)
- Hosted distribution is undecided and out of scope. Artifact packs accept only local tarballs.
- Pi rules placement is undecided: Pi reads `AGENTS.md` files in the project root and `~/.pi/agent/`, which other tools share. The Pi target writes no rules until that is chosen.

## 3. Quick Wins (4b)
- `--agent claude --global --pack standards` is the global standards install and installs `/plan-review` to `~/.claude/skills/`.

## 4. Deferred Items (4c)
- Pi MCP registration (`.pi/mcp.json`, `~/.pi/agent/mcp.json`) for artifact packs.
- Codex MCP registration for artifact packs.
- A Pi rules file, and `--global` for artifact packs.
