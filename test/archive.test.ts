import assert from "node:assert/strict";
import test from "node:test";
import { heron } from "./hybrid-fixture.js";
import { COLUMNS } from "../src/store.js";
import { recallMemory, resolveMemory } from "../src/skill.js";

const { ARCHIVE_TAB, mergeArchive, planArchive } = await import(
  new URL("../skills/checkpoint-drive/scripts/archive.mjs", import.meta.url).href
);
const session = (id: string, day: number, scope = "project") => [
  id,
  "2026-10-" + String(day).padStart(2, "0") + "T12:00:00Z",
  scope,
  "checkpoint",
  "Session " + id,
  "Fictional event",
  "",
  "Check the list.",
];
const fixture = () => {
  const tables = heron();
  tables.Sessions.push(
    session("S2", 7),
    session("S3", 8, "PROJECT"),
    session("S4", 12, "Print   planning"),
    session("S5", 11, "print planning"),
    session("S6", 1),
    session("S7", 10, "Print Planning"),
    session("S8", 11),
    session("S9", 13),
  );
  tables.Relationships.push(["S6", "uses", "E1"], ["T1", "derived_from", "S8"]);
  return tables;
};
type Tables = Record<string, string[][]>;
const metadata = (tables: Tables) =>
  Object.entries(tables).map(([title, rows], i) => ({
    title,
    sheetId: i * 2,
    rowCount: rows.length,
    columnCount: rows[0].length,
  }));
const options = (tables: Tables, archive?: string[][]) => ({
  tables,
  sheets: metadata(archive ? { ...tables, [ARCHIVE_TAB]: archive } : tables),
  archive,
});
const ids = (matrix: string[][]) => matrix.slice(1).map((r) => r[0]);

// Execute the plan against a minimal in-memory Sheets grid, independently of
// the planner's expected results. Reject any attempt to overwrite prior data.
function apply(input: ReturnType<typeof options>, requests: Record<string, any>[]) {
  const grids = new Map<number, string[][]>();
  for (const s of input.sheets) {
    const rows = input.tables[s.title] ?? input.archive!;
    grids.set(s.sheetId, structuredClone(rows));
  }
  for (const r of requests) {
    assert.equal(Object.keys(r).length, 1);
    if (r.addSheet) {
      const { sheetId, title, gridProperties: p } = r.addSheet.properties;
      assert.equal(title, "Session Archive");
      assert.equal(p.frozenRowCount, 1);
      assert.equal(p.columnCount, COLUMNS.length);
      assert.ok(!grids.has(sheetId));
      grids.set(
        sheetId,
        Array.from({ length: p.rowCount }, () => []),
      );
    } else if (r.appendDimension) {
      const { sheetId, length, dimension } = r.appendDimension;
      assert.equal(dimension, "ROWS");
      for (let i = 0; i < length; i++) grids.get(sheetId)!.push([]);
    } else if (r.copyPaste) {
      const { source, destination, pasteType } = r.copyPaste;
      assert.equal(pasteType, "PASTE_VALUES");
      const from = grids.get(source.sheetId)!;
      const to = grids.get(destination.sheetId)!;
      for (const range of [source, destination]) {
        assert.equal(range.startColumnIndex, 0);
        assert.equal(range.endColumnIndex, COLUMNS.length);
      }
      const height = source.endRowIndex - source.startRowIndex;
      assert.equal(height, destination.endRowIndex - destination.startRowIndex);
      for (let i = 0; i < height; i++) {
        const j = destination.startRowIndex + i;
        assert.deepEqual(to[j], []);
        to[j] = from[source.startRowIndex + i].slice();
      }
    } else {
      const { sheetId, dimension, startIndex, endIndex } = r.deleteDimension.range;
      assert.equal(dimension, "ROWS");
      assert.ok(startIndex > 0);
      grids.get(sheetId)!.splice(startIndex, endIndex - startIndex);
    }
  }
  return grids;
}

test("archival keeps the current handoff per normalized scope and both graph endpoints", () => {
  const input = options(fixture());
  const original = structuredClone(input);
  const plan = planArchive(input);
  assert.deepEqual(input, original);
  assert.equal(plan.archiveSheetId, 1);
  assert.deepEqual(ids(plan.active), ["S1", "S4", "S6", "S8"]);
  assert.deepEqual(ids(plan.archived), ["S2", "S3", "S5", "S7", "S9"]);
  assert.equal(plan.remaining, 4);
  assert.equal(plan.moved, 5);
  const grids = apply(input, plan.requests);
  const actual = grids.get(input.sheets.find((s) => s.title === "Sessions")!.sheetId);
  assert.deepEqual(actual, plan.active);
  assert.deepEqual(grids.get(plan.archiveSheetId), plan.archived);
  const tables = { ...input.tables, Sessions: plan.active };
  const full = mergeArchive(tables, plan.archived);
  for (const scope of [undefined, "print planning", "project", "events"]) {
    const before = resolveMemory(input.tables, { scope });
    assert.deepEqual(resolveMemory(tables, { scope }), before);
    assert.deepEqual(resolveMemory(full, { scope }), before);
  }
  assert.equal(recallMemory(tables, { id: "S3", include_history: true }).records.length, 0);
  const hit = recallMemory(full, { id: "S3", include_history: true }).records;
  assert.equal(hit[0].id, "S3");
  assert.equal(hit[0].current, false);
  const retry = planArchive(options(tables, plan.archived));
  assert.equal(retry.moved, 0);
  assert.deepEqual(retry.requests, []);
});

test("subsequent compaction preserves existing archive rows and exact cell text", () => {
  const tables = fixture();
  tables.Sessions[2][4] = "=literal content";
  const archive = [[...COLUMNS], session("H1", 14)];
  const input = options(tables, archive);
  const plan = planArchive({ ...input, keepPerScope: 2 });
  assert.deepEqual(ids(plan.active), ["S1", "S4", "S5", "S6", "S8", "S9"]);
  assert.deepEqual(ids(plan.archived), ["H1", "S2", "S3", "S7"]);
  assert.deepEqual(plan.requests[0].appendDimension, {
    sheetId: plan.archiveSheetId,
    dimension: "ROWS",
    length: 3,
  });
  const saved = apply(input, plan.requests).get(plan.archiveSheetId)!;
  assert.deepEqual(saved, plan.archived);
  assert.equal(saved[2][4], "=literal content");
  assert.deepEqual(archive, [[...COLUMNS], session("H1", 14)]);
  input.sheets.at(-1)!.rowCount += 100;
  assert.ok(planArchive(input).requests.every((r: any) => !r.appendDimension));
});

test("a timestamp tie at the retention boundary remains live and no-op plans create nothing", () => {
  const data = heron();
  assert.deepEqual(planArchive(options(data)).requests, []);
  data.Sessions.push(session("S2", 3), session("S3", 3), session("S4", 2));
  const plan = planArchive({ ...options(data), keepPerScope: 2 });
  assert.deepEqual(ids(plan.active), ["S1", "S2", "S3"]);
  assert.deepEqual(ids(plan.archived), ["S4"]);
  for (const keepPerScope of [0, -1, 0.5, NaN, Infinity])
    assert.throws(() => planArchive({ ...options(data), keepPerScope }), /at least one/);
});

test("refuse missing snapshots, duplicate tab IDs, stale dimensions and omitted graph links", () => {
  const input = options(fixture());
  const archived = options(input.tables, [[...COLUMNS]]);
  assert.throws(() => planArchive({ ...archived, archive: undefined }), /must agree/);
  assert.throws(() => planArchive({ ...input, archive: archived.archive }), /must agree/);
  assert.throws(
    () => planArchive({ ...input, sheets: [...input.sheets, input.sheets[0]] }),
    /duplicate/,
  );
  const bad = structuredClone(input);
  bad.sheets.find((s) => s.title === "Sessions")!.rowCount--;
  assert.throws(() => planArchive(bad), /metadata/);
  delete input.tables.Relationships;
  assert.throws(() => planArchive(input), /graph snapshot/);
});

test("existing history cannot revive an old scope, change guidance or shadow another ID", () => {
  const tables = fixture();
  for (const row of [
    session("S30", 20, "missing"),
    session("S30", 12, "PRINT planning"),
    session("S30", 13, "print planning"),
    session("D2", 8),
    session("E1", 9),
    tables.Sessions[2],
    [...session("H", 1), "", "extra"],
    [],
  ]) {
    const archive = [[...COLUMNS], row];
    assert.throws(() => mergeArchive(tables, archive));
    assert.throws(() => planArchive(options(tables, archive)));
  }
  assert.throws(() => mergeArchive(tables, [["id"]]), /header/);
  tables.Relationships.push(["E1", "uses", "H1"]);
  assert.throws(() => mergeArchive(tables, [[...COLUMNS], session("H1", 4)]), /Graph references/);
});

test("header-only archives are inert and session supersedes links or entity collisions block moves", () => {
  const tables = fixture();
  const empty = [[...COLUMNS]];
  assert.deepEqual(mergeArchive(tables, empty), tables);
  assert.equal(planArchive(options(tables, empty)).moved, 5);
  tables.Sessions[2][6] = "S3";
  assert.throws(() => planArchive(options(tables, empty)), /replacement link/);
  tables.Sessions[2][6] = "";
  tables.Decisions[1][6] = "S3";
  assert.throws(() => planArchive(options(tables, empty)), /replacement link/);
  tables.Decisions[1][6] = "";
  tables.Entities.push(["S3", "A duplicate", "", "project"]);
  assert.throws(() => planArchive(options(tables, empty)), /duplicate entity/);
});

test("a large contiguous history uses one data copy and one row deletion", () => {
  const tables = heron();
  for (let i = 0; i < 10000; i++) tables.Sessions.push(session("H" + i, 1));
  const plan = planArchive(options(tables));
  assert.equal(plan.requests.length, 4);
  assert.equal(plan.moved, 10000);
  assert.deepEqual(plan.active, tables.Sessions.slice(0, 2));
  assert.equal(plan.requests[2].copyPaste.destination.endRowIndex, 10001);
  assert.equal(plan.requests[3].deleteDimension.range.endIndex, 10002);
});
