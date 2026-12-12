# Hosts with a configured Checkpoint Drive MCP server

Use these tools only when they are actually available for the intended project. A Google connection in one client grants no access in another. If the host uses native Google actions instead, follow [the native route](host-drive.md).

1. Call `resume_project` with the project name and exact work scope if known. Use `task` for relevance. Set `hybrid: true` only for a known [hybrid memory](hybrid.md) and a nonempty task. Report a fallback when the host cannot compare vectors. Follow `next_offset` through the needed pages before concluding that a decision is missing. Keep project-wide policy. Do not guess an ambiguous identity. Use `list_projects` only within the user's allowed search scope.
2. Work from `apply`, `open_tasks`, `checkpoint` and supporting `context`. Keep `pending` tentative. Resolve conflicts via `recall` with ID and `include_history: true` before relying on a disputed choice. Respect the project's review rules.
3. For authorized changes only, use `remember` for a new record and `supersede` with the current ID for a replacement. Follow the same [status and evidence rules](host-drive.md) as the native route. Use `create_project` only on an explicit setup request within the accessible destination.
4. When authorized to keep progress, call `checkpoint` before reporting a milestone, decision, blocker, handoff or interruption. Include `summary`, `next_action`, the exact scope and remaining `open_questions`. If the input schema supports it, set `automatic` to `milestone`, `decision`, `blocked`, `handoff` or `interruption` for automatic saves. Otherwise compare to the current handoff first. Use one writer and skip unchanged progress.
5. Supply a stable new `request_id` per mutation. Confirm the returned record. If the connection breaks, reconcile by ID with `recall` including history before any retry. Reuse an ID only for the same operation. Never switch stores to retry.

An MCP memory server alone cannot read a Google Doc. For migration, require access to the user-selected Doc and verified destination history through the [migration procedure](migrate.md).

The standalone server's `recall` searches the active memory tabs, including superseded records when requested. It does not read `Session Archive`. If a requested handoff may have been archived, explain the coverage gap. The [archive procedure](archive.md) requires a linked host or a separately authorized native connector.
