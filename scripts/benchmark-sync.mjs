// Run with Node 22.14+ in this checkout. No Google calls or persisted fixtures.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  COLUMNS,
  TABS,
  HYBRID_HEADERS,
  planHybridIndex,
} from "../skills/checkpoint-drive/scripts/resolve.mjs";
import { planArchive, ARCHIVE_TAB } from "../skills/checkpoint-drive/scripts/archive.mjs";
import { encodeLocal } from "../skills/checkpoint-drive/scripts/encoder.mjs";
import { startAgentSync } from "../skills/checkpoint-drive/scripts/sync-agent.mjs";

const large = process.argv[2] === "--large";
assert(process.argv.length === 2 || (large && process.argv.length === 3));
const count = large ? 118900 : 1000;
const tables = Object.fromEntries([
  ...Object.values(TABS).map((name) => [name, [[...COLUMNS]]]),
  ...Object.entries(HYBRID_HEADERS).map(([name, header]) => [name, [[...header]]]),
]);
const date = "2026-12-01T00:00:00Z";
tables.Decisions.push(
  [
    "D7",
    date,
    "project",
    "accepted",
    "Use synthetic customer data for product demonstrations.",
    "Trial",
  ],
  [
    "D11",
    date,
    "project",
    "accepted",
    "Ask arriving visitors to show the code LANTERN-73.",
    "Trial",
  ],
  ["D5", date, "project", "accepted", "Give employees twenty days of annual leave.", "Trial"],
);
tables.Facts.push([
  "F1",
  date,
  "project",
  "confirmed",
  "The shuttle leaves every 12 minutes.",
  "Trial",
]);
tables.Sessions.push([
  "latest",
  date,
  "project",
  "checkpoint",
  "Ready.",
  "Trial",
  "",
  "Review the draft.",
]);
tables.Entities.push(
  ["E1", "Display", "pier kiosk", "project"],
  ["E2", "Roster", "directory", "project"],
);
tables.Relationships.push(["E1", "depends_on", "E2"], ["E2", "governed_by", "D7"]);
const index = planHybridIndex(tables);
const vectors = await encodeLocal(index.pending.map((d) => d.text));
if (vectors) Object.assign(tables, index.finish(vectors));
const old = [
  "2023-01-01T10:00:00Z",
  "project",
  "checkpoint",
  "H".repeat(1980),
  "E".repeat(790),
  "",
  "N".repeat(580),
  "Q".repeat(780),
];
// Unique IDs and shared strings model logical cell volume, not network or RAM cost.
for (let i = 0; i < count; i++) tables.Sessions.push(["S" + String(i).padStart(6, "0"), ...old]);
const bytes = (data) =>
  Object.values(data).reduce(
    (sum, rows) => rows.reduce((n, r) => n + r.reduce((a, s) => a + Buffer.byteLength(s), 0), sum),
    0,
  );
const before = bytes(tables);
assert(before < 500_000_000);
const metadata = () =>
  Object.entries(tables).map(([title, rows], sheetId) => ({
    title,
    sheetId,
    rowCount: Math.max(2, rows.length),
    columnCount: rows[0].length,
  }));
const start = performance.now();
const plan = planArchive({ tables, sheets: metadata() });
const planMs = Math.round(performance.now() - start);
assert.equal(plan.moved, count);
tables.Sessions = plan.active;
const active = bytes(tables);
tables[ARCHIVE_TAB] = plan.archived;
const fileId = "trial",
  account = "fictional";
const ok = (structuredContent) => ({ structuredContent });
const meta = metadata().map((p) => ({
  properties: {
    title: p.title,
    sheetId: p.sheetId,
    gridProperties: { rowCount: p.rowCount, columnCount: p.columnCount },
  },
}));
let calls = 0;
const actions = {
  get_profile() {
    calls++;
    return ok({ id: account });
  },
  get_file_metadata() {
    calls++;
    return ok({
      id: fileId,
      title: "PCK Memory — Trial",
      trashed: false,
      mime_type: "application/vnd.google-apps.spreadsheet",
    });
  },
  get_spreadsheet_metadata() {
    calls++;
    return ok({ spreadsheetId: fileId, sheets: meta });
  },
  get_spreadsheet_cells({ ranges }) {
    calls++;
    const sheets = ranges.map((range) => {
      const [, title, from, , to] = /^'(.+)'!A(\d+):([A-Z])(\d+)$/.exec(range);
      assert.notEqual(title, ARCHIVE_TAB);
      return {
        properties: meta.find((s) => s.properties.title === title).properties,
        data: [
          {
            startRow: Number(from) - 1,
            rowData: tables[title]
              .slice(Number(from) - 1, Number(to))
              .map((r) => ({
                values: r.map((stringValue) => ({ userEnteredValue: { stringValue } })),
              })),
          },
        ],
      };
    });
    return ok({ spreadsheetId: fileId, sheets });
  },
};
const directory = mkdtempSync(join(tmpdir(), "checkpoint-fit-"));
try {
  const session = await startAgentSync(actions, { account, fileId, directory });
  const prior = calls,
    results = [];
  for (const task of ["pier kiosk", "What does the pier kiosk depend on?", "pier kiosk"]) {
    const started = performance.now();
    const page = await session.resume({ task, hybrid: true });
    assert.equal(page.checkpoint.id, "latest");
    assert.equal(page.apply[0].id, "D7");
    assert.equal(page.sync.cacheHit, true);
    results.push(Math.round((performance.now() - started) * 10) / 10);
  }
  session.close();
  assert.equal(calls, prior);
  const cacheBytes = readdirSync(directory).reduce(
    (n, f) => n + statSync(join(directory, f)).size,
    0,
  );
  console.log(
    JSON.stringify({
      node: process.version,
      moved: count,
      before,
      active,
      planMs,
      archiveReads: 0,
      model: !!vectors,
      cachedCalls: calls - prior,
      queryMs: results,
      cacheBytes,
    }),
  );
} finally {
  rmSync(directory, { recursive: true, force: true });
}
