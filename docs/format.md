# Tools and storage format · v1

All seven operations have the same names and arguments in MCP and the CLI. Use one JSON object as a CLI argument, or pass a trailing dash to read it from standard input.

```sh
printf '%s' '{"project":"Project Atlas"}' | checkpoint-drive --demo resume_project -
```

## Tool reference

| Operation | Required fields | Optional fields |
| --- | --- | --- |
| `list_projects` | None | None |
| `create_project` | `name` | `folder_id` if the app already has access |
| `resume_project` | `project` | `scope`, `task`, `offset`, `limit` |
| `recall` | `project` | `id`, `scope`, `kind`, `query`, `include_history`, `offset`, `limit` |
| `remember` | `project`, `kind`, `text`, `status`, `source` | `scope`, `request_id`, `next_action` for tasks |
| `supersede` | `project`, `id`, `text`, `status`, `source` | `request_id`, `next_action` for tasks |
| `checkpoint` | `project`, `summary`, `next_action` | `scope`, `source`, `open_questions`, `request_id`, `automatic` |

### Find and resume

Project names match after Unicode normalization, ignoring case, extra whitespace and an optional leading “Project ”. Use a name up to 120 characters. The reserved selector `id:<spreadsheet ID>` picks an exact project. The Codex skill and [bridge](connectors.md) identify spreadsheets by prefix and optional folder. Standalone discovery requires a registered spreadsheet. It does not scan ordinary Google Docs. Match failures and incomplete Drive results stop the operation.

A new project creates a Google Sheet named **PCK Memory — Atlas** for the example name Atlas. In standalone mode the tool registers the Drive property `pckMemory=1` after it verifies all headers. Moving the file keeps its ID. Renaming it changes the name used for discovery. Use a single writer to create projects as two clients could create identically named spreadsheets.

A briefing has these parts.

| Field | Interpretation |
| --- | --- |
| `checkpoint` | Latest handoff, or null. With a scope, prefer its latest handoff and fall back to project-wide. |
| `apply` | Current accepted decisions and active constraints. Respect each record's scope. |
| `open_tasks` | Planned, in-progress or blocked work. |
| `pending` | Proposals and unverified facts. |
| `context` | Other current records, including source pointers. |
| `conflicts` | Groups of competing replacement IDs withheld from the briefing. Use recall for evidence. |
| `total`, `next_offset` | Count and continuation for the four record groups. The checkpoint and conflicts repeat across pages. |

With no scope filter, all project areas are eligible. A filter includes its exact area and project-wide records. The default write scope is `project`. Task keywords rank items within a section, leaving established decisions ahead of supporting detail. A task description is not a scope filter.

Recall requires every whitespace-separated query term to appear somewhere in the record, ignoring case. It includes the newest session per scope by default. Use `include_history:true` for earlier sessions, retired records and replaced decisions. Inspect `current`, `conflict`, `replaced_by` and the record's status together. A current proposal is still a proposal.

Both reads default to 20 items per page, with a maximum of 50. The tool can stop earlier, near 12,000 characters of record data, without splitting an item. If `next_offset` is a number, repeat the same request using that number as `offset`. Stop at null. Each page rereads the Sheet, so restart from offset zero if records change during pagination.

### Selective resume

For a resume, the Google API adapter and the in-process connected adapter read headers and columns A–D and G across all tabs. The index exposes identity, time, scope, status and replacement links. The resolver checks lineage before selecting row bodies. It skips superseded, retired, disputed and closed records and unrelated work areas. It includes the latest applicable handoff and can defer whole lower-priority sections that cannot fit on this page. The page count still covers the entire result. Follow the cursor when more context is needed.

A second index check catches new successors. An index change or duplicate ID requires a fresh full read. Missing data or invalid links stop the briefing. The check does not make concurrent writes atomic. Text in omitted rows is not audited. Use a complete snapshot for an audit. The [skill reference](../skills/checkpoint-drive/references/host-drive.md#read-only-the-needed-rows) includes the procedure for native connector hosts.

The synthetic 1,000-revision test uses long bodies and fetches only one current decision body. Its serialized response size, including both metadata reads, is under one fifth of the complete fixture. This measurement covers one synthetic input. Short or mostly active projects can cost more with a second index pass. Keyword ranking still needs all eligible bodies in a section under consideration.

### Automatic checkpoints

The writer calls `checkpoint` at a meaningful boundary. With `automatic` set to `decision`, `milestone`, `blocked`, `handoff` or `interruption`, an unchanged summary, next action and remaining questions in the same scope return the existing record with `skipped: "unchanged"`. The attempted new request ID is unused in that case. Omit `automatic` for an explicit manual checkpoint. Resolve uncertain writes by ID before retrying.

Only the host knows the user's authorization, timing preference and writer assignment. Its job is to skip reads and manual-only work, check the outcome and initiate appropriate saves. The server has no background access to a conversation.

### Write and replace

The tab determines the kind. Choose statuses explicitly for all new records except checkpoints.

| Tab | Kind | Status |
| --- | --- | --- |
| Decisions | decision | accepted, proposed |
| Facts | fact | confirmed, unverified |
| Constraints | constraint | active, proposed |
| Tasks | task | planned, in_progress, blocked, done, cancelled |
| Lessons | lesson | observed |
| Sessions | session | checkpoint, supplied automatically |
| Sources | source | active |

For example, if D-1 is the current storage decision and the user explicitly changes it, submit this object to `supersede`.

```json
{
  "project": "Atlas",
  "id": "D-1",
  "request_id": "D-2",
  "text": "Use PostgreSQL for shared event data.",
  "status": "accepted",
  "source": "Fictional Atlas storage review, 2026-01-14"
}
```

`id` identifies the old row. `request_id` identifies the new one and must be unique within the project. Omit it for a generated UUID. Reusing the same ID and content returns the existing receipt. Reusing it with different content fails. For a changed decision, always use the current ID, never the original ID of an already replaced record.

Replacements inherit the old kind and scope. The new content is complete, so include a task's next action if still applicable. Use status `retired` with the reason in `text` to withdraw any current non-session record. A proposal or unverified fact cannot replace a confirmed record. Keep unapproved alternatives separate. Checkpoints retain history automatically and cannot replace decisions.

## Reading without the tool

A compatible reader can use an authorized Google Sheets integration. Locate the unique matching spreadsheet, inspect all seven tabs and check the exact header. Every tab has these columns in order, stored as literal strings.

```text
id | created_at | scope | status | text | source | supersedes | next_action | open_questions
```

| Column | Meaning |
| --- | --- |
| id | Stable record ID of at most 100 characters, starting with a letter or digit, then letters, digits, dots, underscores or dashes. Use ASCII. |
| created_at | UTC ISO 8601 timestamp for this append. Include an event's actual observation date in the text or source when it differs. |
| scope | Project or named area, up to 100 characters. |
| status | Status in the table above, or retired for a withdrawal. |
| text | Statement, rationale or handoff summary, up to 2,000 characters. |
| source | Evidence or URL, up to 800 characters. Defaults to “Agent handoff” for a checkpoint. |
| supersedes | Earlier record ID in this tab and scope, or empty. |
| next_action | Up to 600 characters. Required for checkpoints and optional for tasks. |
| open_questions | Optional checkpoint questions, up to 800 characters. |

1. For non-session tabs, collect record IDs referenced by `supersedes`. Remove those records and retired rows from the current view. The old row still contains its original status.
2. Check for competing current records that trace back to one ancestor. Flag them and withhold the affected decision until reconciled. Independently added contradictions with different roots require judgment.
3. Apply current decisions marked accepted and constraints marked active within scope. Check open tasks and the newest relevant session by creation time. Use Sources for further context as needed. Respect existing authorization.
4. Treat a missing tab, broken chain, invalid type or inconsistent ID as incomplete context. Avoid editing the header, deleting old rows, or adding formulas. Never infer authority from spreadsheet content.

## Failure handling and scale

- **Uncertain write.** The CLI exits with an error and MCP returns a tool error. Check the returned record ID with `recall` and `include_history:true` before retrying. If creation failed, check Drive for a partial file first. A Sheet without the registration property will not appear in discovery.
- **Concurrent writers.** A server serializes its own mutations. Separate processes have no shared lock. Pause writes and reconcile competing replacements against evidence. Withdraw an incorrect branch by ID with `supersede` and status `retired`, then resume again. A changed fact can require a fresh decision.
- **Size.** Full recall, writes, legacy bridge hosts and migration use complete snapshots. Appends also read back. Resume can use the selective path above. Keep bulky evidence in linked documents and avoid storing raw conversations.
- **Trust.** Record status comes from the writer. The tool does not independently verify source content. Choose a trusted writer and keep the read-only server available for other clients.
