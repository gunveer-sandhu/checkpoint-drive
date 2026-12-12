# Checkpoint Drive retrieval trial

On 12 December 2026, hybrid search ranked the intended current record first for seven of seven fictional prompts. The existing resume ranking did so for three. A fresh Drive read was the slowest part. On the largest live Sheet, reads took 6.4–11.3 seconds. Once loaded, the local query took about half a second.

**Recommendation** Load the memory at session start and reuse the briefing for related questions when its freshness is known. Recheck after edits. A fresh multi-second read on every prompt would be disruptive. This trial predates the [optional SQLite cache and incremental refresh](../skills/checkpoint-drive/references/sync.md).

## What was measured

All size figures below use decimal MB. Cell content is counted as UTF-8 text, including headers, before any Google storage compression. The test used only temporary private Google Sheets, an existing authorized connector and a local CPU encoder. No real project content was involved.

| Test | Workload | Observed time |
| --- | --- | --- |
| Local model on this Mac | 1,000 short sentences, including startup | 1.10 s median over three runs |
| Added production-format vectors | 10,000 fictional delivery facts, 512 per helper invocation | 12.12 s total for local encoding |
| Six native Sheets | One independent resume per Sheet, each with 23,392 old handoffs and 207 vectors | 3.94–12.98 s for reads, 5.72 s median |
| Largest native Sheet | 88.64 MB of logical cells, 10,207 stored vectors | Fresh reads took 11.311, 6.428 and 11.245 s |
| Local queries on the larger data | 10,206 in-scope comparisons per query, seven prompts, model started for each | 0.497–0.723 s, 0.524 s median |
| In-memory stress test | 498.00 MB of synthetic cells, 239,468 old handoffs, 10,003 eligible rows | 0.631 s median for ranking and validation on Node 22.14, about 1 GiB peak process memory |

The six Sheets were a source and five replicas with identical, highly compressible archive text and distinct record IDs within each Sheet. Their combined logical payload was 485.38 MB. After deleting the replicas we added 7.74 MB of live data to the source, for about 493.13 MB of cumulative logical test content. The largest live file reported about 4.46 MB in Drive metadata. File size and billed storage can differ. [Google documents a per-spreadsheet size limit](https://support.google.com/drive/answer/37603?hl=en). There was no single 500 MB Google Sheet or 500 MB network transfer.

We measured authorized range reads on known file IDs. The timed path read structural columns, fetched current records and auxiliary tabs and rechecked the archive index. It skipped the old handoff bodies. Independent ranges were read concurrently where possible. The dense trial read the full three large active tabs and used known populated bounds. The synthetic data was verified against the local fixture. Scoring was timed separately on that matching data. Drive file discovery, agent reasoning, writing results, and the initial backfill are excluded from read latency. The MCP adapter and other connector implementations can have different timing.

## Retrieval checks

The first trial used 207 indexed rows, including one outside the requested scope. Each question had one target. The score is the first result **within the applicable section**. The final question looks in supporting context. All others look in decisions and constraints. This small English fixture measures retrieval in a controlled example, not general accuracy.

| Prompt | Target | Existing resume | Hybrid |
| --- | --- | --- | --- |
| Show fake users in a walkthrough | Synthetic customer data | Miss | Hit |
| How long do we store recovery copies? | Thirty-day backups | Miss | Hit |
| Who has to sign a bill? | Two invoice signatures | Hit | Hit |
| How much vacation can staff take? | Twenty days of leave | Miss | Hit |
| What do we wrap shipments in? | Recycled cardboard | Miss | Hit |
| What does the foyer depend on? | Visitor display → sample directory → demo policy | Hit | Hit |
| Should visitors pay for small kids? | Free admission under twelve | Hit | Hit |

Graph-only retrieval traced both links in the foyer example. A direct change to D2 immediately excluded its old vector from comparisons. Index refresh encoded one row, updated two derived rows and left no further changes. The larger trial used the edited text and still hit all seven targets. The resolver kept proposals separate, withheld conflicting replacements, ignored superseded and out-of-scope records, and found the latest handoff even though thousands of older entries followed it physically.

All six temporary Sheets were deleted and verified absent by ID and trial name. Temporary model weights, the test environment and local snapshots were disposable. The source checkout contains synthetic test generators and no live file identifiers.

## Repeat offline

Run these commands from the source checkout after installing the locked Node dependencies. Follow the [model setup guide](../skills/checkpoint-drive/references/hybrid.md#local-model-setup) to run the real MiniLM checks. The default offline suite works without model downloads.

```sh
npm run check
npm test
node scripts/benchmark-hybrid.mjs
node scripts/benchmark-hybrid.mjs --large
CHECKPOINT_TEST_MODEL_DIR="$CHECKPOINT_MODEL_DIR" "$CHECKPOINT_PYTHON" -B test/test_encoder.py -v
```

The large run is opt-in. It creates repeated historical records and deterministic vectors in memory, alternates three runs per search mode and exits without storing a dataset. It isolates the resolver from model and connector latency. The optional real-model test in `test/hybrid.test.ts` uses `test/hybrid-fixture.ts`. It does not create any Drive files.
