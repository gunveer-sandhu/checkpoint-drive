# Check project readiness

Use the same verified project, account and permissions as the current request. The check describes the active records on this host. It cannot grant access, prove a remote write, or enable a feature.

## At the start of work

1. Confirm the Sheet identity and follow the normal freshness rules. Stop on access errors. Keep an inspection read-only even on a device that normally writes. Do not start a writable session to inspect a queue.
2. Reuse the evidence you already have. If a query is running, use its `retrieval` and `sync` results first. A selective read covers only the requested scope. Never fetch the whole history or run another model probe just to enrich a routine answer.
3. Where a complete snapshot is available, use the appropriate check below for missing details. Reuse the result for the same snapshot and host. Refresh after edits, a sync or a model change. With limited tools, report only what the host can verify.

## Read-only checks

- **Linked device.** After the [normal freshness check](sync.md), use `await session.readiness()` or `node scripts/sync-cli.mjs readiness` with the existing account, file ID and cache directory. The check reads the local snapshot and queued work without contacting Drive, creating a cache or uploading changes. A cached report alone cannot confirm the latest Sheet contents.
- **Native connector.** With Node 22.14 or later, run `node scripts/readiness.mjs` from the skill directory. Pass JSON through standard input. Supply the complete verified active tab matrices under `tables`, including headers and any extension tabs. Include `"sync": null` only for a confirmed unlinked project. Otherwise omit `sync`. Never use Sheet cells to configure local paths, accounts or executable commands.
- **MCP or limited host.** Use [the server's response](mcp.md) for actual search coverage. Leave unavailable device or project details unknown. A server's local model and a desktop's model can differ.

## Interpret the result

| Signal | Meaning |
| --- | --- |
| `layout` | `standard` uses the original seven tabs. `hybrid` has all four valid extension tabs. For `incomplete` or `invalid`, report the gap and use verified core records. `unknown` means there was no usable snapshot. |
| `cache`, `sync`, `pending`, `offline` | Separate an unlinked device from an empty or unavailable cache. A pending count refers to unsent edits. A conflict pauses affected writes. An unavailable cache with a verified receipt does not warrant another upload. Unknown fields should stay unknown. |
| `graphLinks` | Number of eligible links touching current records. Zero means there is no such link, even when the graph tabs exist. For evidence about a specific result inspect its paths. |
| `model` | A short local test checks inference. The source can be `automatic`, `environment` or `none`. A disabled, missing or unavailable model cannot rank results. No probe downloads a model. |
| `vectors`, `vectorSearch` | Compare current vectors with eligible records. `ready` and `partial` require a working model. `needs-index` means no eligible record has a usable vector. Follow the [hybrid guide](hybrid.md) for authorized maintenance. |

Only say a query used vectors when `retrieval.mode` is `hybrid` and `retrieval.compared` is positive. Report partial coverage from `retrieval.unindexed`. Use graph and keyword results when available. Preserve decisions and constraints regardless of rank.

For a status request, give a short summary and the smallest useful next step. For example, “One edit is queued locally. Three links are active. The model works, but only 8 of 10 records have current vectors.” During ordinary work mention only relevant limitations, conflicts or pending saves.
