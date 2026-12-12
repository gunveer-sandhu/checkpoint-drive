#!/usr/bin/env node
// node scripts/benchmark-hybrid.mjs [--large]
// Resolver-only test. No Drive, model downloads, credentials, or stored fixtures.
// Count logical UTF-8 bytes of literal cell values, including headers and indexes.
// These are neither wire bytes nor a prediction of Google's storage accounting.
import assert from "node:assert/strict";
import {
  HYBRID_HEADERS,
  planHybridIndex,
  retrieveMemory,
} from "../skills/checkpoint-drive/scripts/resolve.mjs";

const args = process.argv.slice(2);
assert(!args.length || (args.length === 1 && args[0] === "--large"), "Expected [--large]");
const large = args.length === 1;
const activeFacts = large ? 10_000 : 100;
const target = large ? 498_000_000 : 1_000_000;
const query = { task: "sample visitor profiles", scope: "preview", limit: 10 };
const base = ["Decisions", "Facts", "Constraints", "Tasks", "Lessons", "Sessions", "Sources"];
const header = "id created_at scope status text source supersedes next_action open_questions".split(
  " ",
);
const tables = Object.fromEntries([
  ...base.map((tab) => [tab, [header]]),
  ...Object.entries(HYBRID_HEADERS).map(([tab, columns]) => [tab, [columns]]),
]);
const date = "2026-06-01T12:00:00Z";
const decision = (id, text, scope = "preview") => {
  const row = [id, date, scope, "accepted", text, "Synthetic board", "", "", ""];
  tables.Decisions.push(row);
  return row;
};
decision("old", query.task);
const active = decision("active", "Use invented customer accounts.");
decision("elsewhere", query.task, "sales");
decision("original", query.task);
const left = decision("left", query.task);
const right = decision("right", query.task);
decision("keywords", "Review visitor badges.");
decision("linked", "Refresh the internal screenshots.", "project");
tables.Entities.push(["E1", "Demo roster", "visitor profiles", "preview"]);
tables.Relationships.push(["E1", "governed_by", "linked"]);
for (let i = 0; i < activeFacts; i++) {
  tables.Facts.push([
    "F" + i,
    date,
    "project",
    "confirmed",
    "Archive shelf " + i,
    "Synthetic catalog",
  ]);
}

// Exact matches in the old index try to outrank the valid 0.9 cosine answer.
// The test controls the ranking signal, and does not assess any model's accuracy.
const top = new Set(["old", "elsewhere", "original", "left", "right"]);
const vector = (score) => [score, Math.sqrt(1 - score * score), ...Array(382).fill(0)];
const queryVector = vector(1);
const plan = planHybridIndex(tables);
Object.assign(
  tables,
  plan.finish(
    plan.pending.map(({ id }, i) =>
      top.has(id) ? queryVector : vector(id === "active" ? 0.9 : (i % 151) / 1000),
    ),
  ),
);
active[6] = "old";
left[6] = right[6] = "original";
tables.Sessions.push([
  "latest",
  date,
  "preview",
  "checkpoint",
  "Ready",
  "Lab",
  "",
  "Check the draft",
]);

const rowBytes = (cells) => cells.reduce((n, text) => n + Buffer.byteLength(text), 0);
let bytes = 0;
for (const sheet of Object.values(tables)) for (const cells of sheet) bytes += rowBytes(cells);
const oldDate = Date.parse("2025-01-01T00:00:00Z");
for (let i = 0; ; i++) {
  // Materialize each old checkpoint independently, without sharing a long repeated string.
  const text = Buffer.from(("Historical entry " + i + ". ").padEnd(1990, "archived.")).toString();
  const record = [
    "S" + i,
    new Date(oldDate + 1000 * i).toISOString(),
    "preview",
    "checkpoint",
    text,
    "Lab",
    "",
    "Read notes",
  ];
  const size = rowBytes(record);
  if (bytes + size > target) break;
  tables.Sessions.push(record);
  bytes += size;
}
assert(bytes <= target && bytes > target - 2200);
const archived = tables.Sessions.length - 2;
const results = [];
// Alternate the order to reduce warmup bias. Every query reparses the entire snapshot.
for (const mode of [false, true, true, false, false, true]) {
  const start = performance.now();
  const page = retrieveMemory(tables, mode ? { ...query, queryVector } : query);
  const ms = Math.round((performance.now() - start) * 10) / 10;
  const ids = page.apply.map((row) => row.id);
  assert.equal(page.total, activeFacts + 3);
  assert.equal(page.checkpoint.id, "latest");
  assert.deepEqual(
    page.conflicts.map((pair) => pair.sort()),
    [["left", "right"]],
  );
  assert.deepEqual(ids, mode ? ["active", "linked", "keywords"] : ["linked", "keywords", "active"]);
  assert.equal(page.retrieval.compared, mode ? page.total : 0);
  const linked = page.retrieval.evidence.find((e) => e.id === "linked");
  assert.deepEqual(linked.paths, ["E1 -[governed_by]-> linked"]);
  if (mode) {
    const first = page.retrieval.evidence.find((e) => e.id === "active");
    assert(first.cosine > 0.89 && first.cosine < 0.91 && !first.lexical && !first.paths);
  }
  results.push({ mode: page.retrieval.mode, ms, ids });
}
const mediansMs = {};
for (const mode of new Set(results.map((r) => r.mode))) {
  const times = results.filter((r) => r.mode === mode).map((r) => r.ms);
  mediansMs[mode] = times.sort((a, b) => a - b)[1];
}
console.log(
  JSON.stringify(
    {
      node: process.version,
      cellValueBytes: bytes,
      archived,
      eligible: activeFacts + 3,
      vectorsIncludingStale: tables.Embeddings.length - 1,
      syntheticVectors: true,
      peakRssKiB: process.resourceUsage().maxRSS,
      mediansMs,
      results,
    },
    null,
    2,
  ),
);
