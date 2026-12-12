# Historical handoffs

Keep each project's current handoffs in `Sessions` and older handoffs in `Session Archive` in the same Google Sheet. The archive uses the same nine literal columns. It stays editable in Sheets. Keep IDs, timestamps and scopes intact. Ordinary resume, offline queries and search indexing use the active tabs. Look in the archive only when older handoffs are requested. Decisions and replacement chains always stay active.

## Connected host

Use the [linked session](sync.md) for a verified account and file. The following calls are independent examples.

```js
// Read-only preview, retaining two recent checkpoints per scope.
const preview = await session.archive({ keepPerScope: 2 });

// Only for an explicitly requested move, from the one designated writer.
const verified = await session.archive({ keepPerScope: 2, apply: true });

// Explicit online history query. Page with next_offset as needed.
const history = await session.recall({ kind: "session", include_history: true });
```

A history query that could include sessions loads the archive. Set `include_archive: false` to restrict it to active records. Use `include_archive: true` for an explicit archived lookup by ID. A full historical lookup requires a connection and can take time.

The default retention is one latest handoff per normalized scope. The planner also preserves ties at the cutoff and handoffs referenced by graph edges. It rejects collisions, newer archived handoffs and missing scopes. Each move copies literal values within the same file and removes the copied active rows in a single Sheets batch. It does not preserve row formatting or copy linked comments. Use only dedicated, plain-text memory grids with no unrelated cells, comments, notes, formulas, validations or chips. Resolve any pending edits first.

The writer reads the active and archived data twice before moving rows and compares both tabs to the plan afterwards. The source row numbers are positional. Sheets cannot prevent a concurrent editor from changing them in the gap before the batch. Run only with exclusive editing access for the duration. On an uncertain result, re-read both tabs and compare record IDs and contents before planning another move. Never replay an old batch. Close other linked sessions before moving records.

If the active history is already too large for a normal initial sync, the same writer can call `projectSync(config, driveTransport(actions, config)).archive(options)` before starting the linked session. Import the two functions from `scripts/sync.mjs` and `scripts/sync-drive.mjs`. Archive operations still need enough RAM to inspect the old history.

## Hosts with separate connector actions

Use the existing Drive connection and the [native read procedure](host-drive.md). The local CLI only analyzes supplied data. It has no Google access.

1. Verify the exact account, file, role, tab IDs and grid bounds. Obtain complete compact literal matrices for all active tabs and the archive, if present. Check every column of both handoff tabs for extra data, including notes and validation. Exclude the archive from the active `tables` object. Supply `archive` separately with its header. Omit it only if the tab does not exist.
2. For historical lookup, pipe `{tables, archive, query}` as JSON to `node scripts/archive-cli.mjs recall`. Do not cache this merged view.
3. For an authorized move, check for pending changes. Pipe `{tables, archive, sheets, keepPerScope}` to `node scripts/archive-cli.mjs plan`. Provide all tab metadata as an array of `{sheetId,title,rowCount,columnCount}`. Review the counts and generated requests. If there are no moves, stop.
4. Read again immediately and replan. Require identical `before` and `after` digests. Send the verified requests in one batch only from the designated writer. When linked, suspend cached reads until the next successful active observation.
5. Re-read both grids. Pipe `{tables,archive,after}` with the planned digest to `node scripts/archive-cli.mjs verify`. Require `verified: true` and refresh the active cache using the sync procedure. Before a later append, use a fresh stable ID and check for collisions in both the active tabs and the archive's ID column.
