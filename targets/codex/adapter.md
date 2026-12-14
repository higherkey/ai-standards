<!-- ai-standards:adapter:codex -->
# OpenAI Codex Adapter

- **Project guidance:** keep project-specific instructions in the repository's root `AGENTS.md`; the synced section is managed by ai-standards-sync and local edits are preserved through its merge-aware sync.
- **Skills:** use the installed project skills from `.agents/skills/` or user skills from `~/.agents/skills/` when their descriptions match the task.
- **Subagents:** use Codex multi-agent delegation only for bounded independent work; give each worker clear ownership and review its result before integrating it.
- **MCP:** keep project MCP servers in the project's existing Codex MCP configuration. This target does not change MCP settings.
