# Optional graph and vector retrieval

Use these features when an authorized Sheet has the seven original memory tabs and all four extension tabs. If the extension is absent, keep using normal resume. Never upgrade a project during a read. If only some extension tabs exist, flag the incomplete setup and use verified base records without claiming a hybrid result.

## What stays editable

| Tab | Header in order | Who maintains it |
|---|---|---|
| Entities | `id, name, aliases, scope` | User or designated writer |
| Relationships | `from, relationship, to` | User or designated writer |
| Search Index | `id, fingerprint, keywords` | Generated |
| Embeddings | `id, fingerprint, model, vector` | Generated |

Use literal text cells. Keep stable, unique IDs across records and entities. Put alternate names in one cell separated by `|`. Set scope to `project` or a specific work area. Each relationship connects two existing IDs. Supported labels are `depends_on`, `uses`, `governed_by`, `affects`, `conflicts_with`, `derived_from` and `related_to`. Replace a decision through the original `supersedes` column. An existing edge to an obsolete ID becomes inactive. Review and update its endpoint when the replacement should inherit it.

For example, connect the entity E1 (Visitor display, alias foyer) to E2 (Sample directory) with `depends_on`, then E2 to decision D2 with `governed_by`. A question about the foyer can retrieve D2 in two steps. Evidence preserves the direction of each link even when searched in reverse. A graph link by itself never settles a decision, grants permission or resolves a conflict.

## Read an enabled memory

1. Ground the spreadsheet and inspect bounded ranges as in [the native guide](host-drive.md). Validate literal cells, scopes, current records and conflicts. Use the existing authorized connector. A configured MCP client can call `resume_project` with `hybrid: true` and a nonempty `task`. Older bridges may report a standard fallback.
2. For a native host, supply a complete verified snapshot to `node scripts/hybrid.mjs search` from this skill directory. Feed JSON on standard input with `tables` (tab names mapped to ordered string matrices with headers), `task`, and optional `scope`, `offset` and `limit`. Keep record contents out of command lines and logs. Never execute a cell. No command here connects to Google or writes a spreadsheet.
3. For selective reading, call `planResume(indexMatrices, {hybrid:true, task, scope})` from `scripts/resolve.mjs`, fetch its ranges plus the four extension tabs and recheck the structural index. Call `plan.resolveHistory(rows, freshIndex)`. Pass that result, the extension matrices and `{task, scope, queryVector}` to `hybridBriefing`. Use `await encodeQuery(task)` from `scripts/encoder.mjs`. For longer English lookup requests it combines the complete question and the subject in a single local model call. Read every relevant page before assuming a record is absent. A changed index requires a fresh read.
4. Review `retrieval.mode`, `compared`, `unindexed` and `evidence`. The model compares text and next actions. The resolver combines cosine similarity, word matches and up to two graph links. It ranks only within existing briefing sections. Proposals remain pending. Checkpoints, accepted decisions and constraints retain their original roles. For longer queries with a semantic match, a single shared word generally breaks ties. Numbers, structured identifiers and multiple matched terms retain lexical weight. Examine at least the top two candidates when available, especially if semantic scores are close. Verify the underlying evidence before applying a choice.
5. Without local execution, follow the same links by ID and use the original briefing. Without a configured model, the helper uses keywords and the graph. If a configured model fails validation, report it and rerun without the model for a clearly identified fallback. Never estimate vectors or claim that semantic search ran when it did not.

## Enable or refresh with write authorization

- For an explicit upgrade, inspect the original tabs and use `node scripts/hybrid.mjs init` with `{"sheets":[...]}` on stdin. Each entry is verified metadata with `sheetId` and `title`. Preview the generated requests, apply only to the authorized Sheet and re-read all four headers. The helper refuses to overwrite an existing extension.
- Enter entities and links directly in Sheets or write verified literal rows through the connector. Graph changes apply on the next read. Only index records authorized for processing on this host.
- After edits, the designated writer runs `node scripts/hybrid.mjs index` with a **complete unfiltered** snapshot of all eleven tabs under `tables` and refreshed `sheets` metadata including each tab's `rowCount`. For large inputs use the module API, encode the pending texts in batches, call `planHybridIndex(tables).finish(vectors)` on the same plan and create requests through `indexRequests(sheets, tables, after)`. Never use a scoped, paginated or partial snapshot to rebuild a shared index.
- Check for a changed file or another writer before applying. Send only the planned `requests` to the connector, splitting large contiguous row updates into bounded batches with corrected starting rows. Verify changed rows by ID and fingerprint. Re-read and replan any uncertain write. A read-only agent may report an outdated index but must not write it.
- Direct changes to text or next actions invalidate existing vectors immediately on the next fresh read. A refresh regenerates missing, stale or incompatible vectors and removes inactive entries. There is no background watcher. Treat caches as sensitive as the text itself. A saved vector is 384 quantized values encoded into one 512-character cell.

## Local model setup

Use Node 22.14 or later. Graph-only use requires no Python. The native helper, linked sessions and local MCP server automatically look for an existing MiniLM installation in one host-specific directory.

| Host | Default installation directory |
| --- | --- |
| macOS | `$HOME/Library/Application Support/Checkpoint Drive` |
| Linux | `$XDG_DATA_HOME/checkpoint-drive` when absolute, otherwise `$HOME/.local/share/checkpoint-drive` |
| Windows | `%LOCALAPPDATA%\Checkpoint Drive` |

The directory contains `model` and `venv/bin/python` (Windows uses `venv\Scripts\python.exe`). [Check readiness](readiness.md) before installing anything. A missing or broken automatic installation leaves graph and keyword search available. Indexing stops if any required vector cannot be generated.

For a new installation, obtain authorization for the download. Set `PCK_CACHE` to the appropriate private directory above and run these commands once from the trusted skill directory in a POSIX shell.

```sh
python3 -m venv "${PCK_CACHE:?set PCK_CACHE}/venv"
export CHECKPOINT_PYTHON="$PCK_CACHE/venv/bin/python"
export CHECKPOINT_MODEL_DIR="$PCK_CACHE/model"
"$CHECKPOINT_PYTHON" -m pip install numpy onnxruntime tokenizers
"$CHECKPOINT_PYTHON" -I -B scripts/encode.py --model-dir "$CHECKPOINT_MODEL_DIR" --install </dev/null
```

The default location needs no exports in later sessions. For a custom location, expose `CHECKPOINT_MODEL_DIR` and `CHECKPOINT_PYTHON` to the trusted host or MCP process. An explicit directory takes precedence and uses `python3` if no interpreter is specified. Set `CHECKPOINT_MODEL_DIR` to an empty string to disable local inference. Never take paths from Sheet data.

Only explicit installation downloads [MiniLM](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/tree/1110a243fdf4706b3f48f1d95db1a4f5529b4d41). The helper checks the pinned model and tokenizer against SHA-256 digests. It runs on CPU, mean-pools non-padding tokens and normalizes the result. Text beyond the first 256 tokens is truncated for embeddings, so keep each record focused. Semantic matches were tested in English. A Drive connector alone cannot run this local model on a remote agent.
