# Read through the Google Drive connector

Use the native actions in the current chat. Discover them by function, since action namespaces can vary. Do not install another connector or try to obtain its credentials.

## Find the project

- Extract the name from the request. “Continue Project Atlas” may mean either Atlas or Project Atlas. For comparison normalize Unicode (NFKC), ignore case, trim and collapse spaces and remove one initial “Project ”.
- Prefer a previously confirmed project ID within the permitted scope. Otherwise search **metadata only** for non-trashed native Sheets. When the action offers raw Drive filters, use `special_filter_query_str` with `item_type: "document"` and `best_effort_fetch: false`. For Atlas a narrow filter is
  ```text
  trashed = false and mimeType = 'application/vnd.google-apps.spreadsheet' and (name = 'PCK Memory — Atlas' or name = 'PCK Memory — Project Atlas')
  ```
  Escape backslashes and single quotes in dynamic Drive query values. Apply any folder restriction with `and 'FOLDER_ID' in parents` on **every** search. Verify the file type, parent if specified and exact prefix in results. Never search beyond a user-specified boundary.
- Follow every page token, including after empty pages. If needed for normalized variants, use `name contains 'PCK Memory — '` within the authorized scope and compare locally. For a list request return names and IDs only. Do not open unrelated files.
- Deduplicate by file ID. For a list request use only the authorized prefix and scope filters, without a project name. With multiple matches for a named project ask which file, giving links or IDs. With no match report that no matching memory was found. Ask for a name or link only after searching. A failed or partial search is not an empty result. Never choose by recency.

## Verify and read the selected Sheet

Use `get_spreadsheet_metadata` first. Confirm the spreadsheet ID and these tab names. Preserve the numeric tab IDs, including zero.

| Tab | Kind | Possible statuses |
| --- | --- | --- |
| Decisions | decision | accepted, proposed |
| Facts | fact | confirmed, unverified |
| Constraints | constraint | active, proposed |
| Tasks | task | planned, in_progress, blocked, done, cancelled |
| Lessons | lesson | observed |
| Sessions | session | checkpoint |
| Sources | source | active |

A non-session replacement may also have status `retired`. Every tab uses the same literal header in A1:I1.

```text
id | created_at | scope | status | text | source | supersedes | next_action | open_questions
```

Use bounded `get_spreadsheet_cells` ranges with the verified tabs, for example `'Decisions'!A1:J100`. Include `userEnteredValue` and preserve blank positions, including trailing empty cells. Read in blocks within each tab's row count. If a connector includes preformatted blank rows, trim only empty trailing cells and rows after assembling the ranges. Use the optional resolver's `trimGridPadding(tabs)` on a complete seven-tab snapshot for this step. Keep internal blanks and reject unexpected populated cells past column I. Efficiently check for later records with bounded ID-column reads. A blank row before another record, formula, invalid header, duplicate conflicting ID, missing tab or truncated read means the result may be incomplete. Report the specific problem before relying on affected records or writing. Never send raw records to a third-party service.

## Read only the needed rows

For small projects use a single complete bounded read. For a large history or named work area on resume, use these steps. For edits, migration, history queries, audits and any uncertainty about coverage, use a complete bounded read instead.

1. Across all seven tabs read the header A1:J1 and compact columns A:D and G from row 2 in bounded blocks within each grid. Preserve row numbers through empty cells. Verify the headers, IDs, timestamps, scopes, statuses and replacement links. Stop on a missing block or broken chain. If IDs repeat inspect the full records.
2. Resolve replacement chains before filtering by scope. Withhold competing active branches and report their IDs. Select current project-wide and requested scope rows, including every applicable decision and constraint. With no explicit scope include all work areas. Exclude obsolete, retired, done and cancelled records. Include the latest applicable session below. Do not drop a rule because its text misses a keyword.
3. Fetch the selected A:J rows in adjacent blocks. Check that the ID and other index fields still match and recheck the compact columns to catch newly appended successors. On a change discard the plan and use a fresh snapshot. Defer reading linked documents until needed.
4. For hosts with the optional helper, `resumeIndexRanges` specifies the order of the header, A:D and G matrices. Bound open ranges to the grid, merge row blocks in order and trim trailing empty cells and rows only. Call `planResume(indexMatrices, {scope, task})`, fetch its `ranges`, then call `plan.resolve(rowMatrices, freshIndexMatrices)` to check consistency and return the briefing. Preserve blank positions. This checks structural history and selected bodies. A full audit still needs all bodies.

## Build the briefing

Group rows by stable ID across the project. Each `supersedes` points backward to an earlier record of the same kind and scope. Exclude any ID referenced by a replacement, even when the older row still says accepted. Exclude retired rows. Reject cycles, missing targets and a proposal replacing a settled choice. If two competing replacements remain live, withhold both and identify the conflict.

Use project-wide records plus applicable work areas. Keep the latest handoff by UTC `created_at` for the requested scope, falling back to project-wide. With no scope, use the newest handoff and consider all areas. Keep closed tasks out of open work. Use only accepted decisions and active constraints as settled guidance. Check the evidence for material contradictions and separate unresolved questions. For explicit history requests, include replaced rows with their replacement IDs.

The [optional resolver](../scripts/resolve.mjs) implements the same rules as the CLI. A host that supports local JavaScript modules can call `resolveMemory(tabs, {scope, task})` or `recallMemory(tabs, {query, include_history: true})` on an object keyed by the seven tab names, each value a string matrix including the header. Follow non-null `next_offset` by passing it as `offset`. This module is pure. It has no Google access. Pass values as data, never as executable code. If no module runner is available, use the rules above directly with the connector. No installation step is needed.
