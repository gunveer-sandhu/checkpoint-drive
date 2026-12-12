import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { COLUMNS, TABS } from "../src/store.js";

const scripts = new URL("../skills/checkpoint-drive/scripts/", import.meta.url);
const { projectSync } = await import(new URL("sync.mjs", scripts).href);
const { driveTransport } = await import(new URL("sync-drive.mjs", scripts).href);
const archived = "Session Archive";
const response = (structuredContent: object) => ({ structuredContent });
const history = { kind: "session", include_history: true, id: "H501" };
const handoff = (id: string, day = 1) => [
  id,
  "2026-11-0" + day + "T12:00:00Z",
  "project",
  "checkpoint",
  "Handoff " + id,
  "Fictional archive trial",
  "",
  "Review the next draft.",
];

// A versionless connector returning bounded, literal cells. Apply the native
// operations to its backing grids rather than returning a canned success.
async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "pck-archive-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const spreadsheetId = "trial";
  const grids: Record<string, string[][]> = Object.fromEntries(
    Object.values(TABS).map((title) => [title, [[...COLUMNS]]]),
  );
  grids.Sessions.push(handoff("current", 3));
  for (let i = 0; i < 502; i++) grids.Sessions.push(handoff("H" + i));
  const names = new Map<number, string>(Object.keys(grids).map((title, i) => [i * 2, title]));
  const properties = (sheetId: number, title: string) => ({
    sheetId,
    title,
    gridProperties: { rowCount: grids[title].length, columnCount: title === archived ? 9 : 26 },
  });
  const reads: string[] = [];
  const hooks = {
    onLayout: () => {},
    afterMove: () => {},
    note: false,
    writes: 0,
  };
  const actions = {
    get_profile: () => response({ id: "person" }),
    get_file_metadata: () =>
      response({
        id: spreadsheetId,
        title: "PCK Memory — Trial",
        mime_type: "application/vnd.google-apps.spreadsheet",
        trashed: false,
      }),
    get_spreadsheet_metadata() {
      hooks.onLayout();
      const sheets = [...names].map(([id, name]) => ({ properties: properties(id, name) }));
      return response({ spreadsheetId, sheets });
    },
    get_spreadsheet_cells(req: { ranges: string[]; cell_fields: string }) {
      const sheets = req.ranges.map((a1) => {
        reads.push(a1);
        const [, title, start, col, end] = /^'(.+)'!A(\d+):([A-Z])(\d+)$/.exec(a1)!;
        const sheetId = [...names].find(([, name]) => name === title)![0];
        const p = properties(sheetId, title);
        const width = col.charCodeAt(0) - 64;
        assert.ok(width <= p.gridProperties.columnCount && +end <= p.gridProperties.rowCount);
        const rowData = grids[title].slice(+start - 1, +end).map((row) => ({
          values: row.slice(0, width).map((stringValue, j) => ({
            userEnteredValue: { stringValue },
            ...(hooks.note && req.cell_fields.includes("note") && row[0] === "H501" && j === 4
              ? { note: "This would be lost." }
              : {}),
          })),
        }));
        return { properties: p, data: [{ startRow: +start - 1, rowData }] };
      });
      return response({ spreadsheetId, sheets: sheets.reverse() });
    },
    batch_update_spreadsheet(req: { spreadsheet_id: string; requests: Record<string, any>[] }) {
      hooks.writes++;
      assert.equal(req.spreadsheet_id, spreadsheetId);
      const grid = (id: number) => grids[names.get(id)!];
      for (const r of req.requests) {
        if (r.addSheet) {
          const { sheetId, title, gridProperties } = r.addSheet.properties;
          assert.ok(!names.has(sheetId) && !grids[title]);
          names.set(sheetId, title);
          grids[title] = Array.from({ length: gridProperties.rowCount }, () => []);
        } else if (r.appendDimension) {
          const { sheetId, length } = r.appendDimension;
          for (let i = 0; i < length; i++) grid(sheetId).push([]);
        } else if (r.copyPaste) {
          const { source, destination } = r.copyPaste;
          const rows = grid(source.sheetId).slice(source.startRowIndex, source.endRowIndex);
          rows.forEach((row, i) => {
            const target = grid(destination.sheetId);
            const index = destination.startRowIndex + i;
            assert.deepEqual(target[index], []);
            target[index] = row.slice(source.startColumnIndex, source.endColumnIndex);
          });
        } else {
          const { sheetId, startIndex, endIndex } = r.deleteDimension.range;
          grid(sheetId).splice(startIndex, endIndex - startIndex);
        }
      }
      hooks.afterMove();
      return response({ spreadsheetId });
    },
  };
  const open = (readOnly = false) => {
    const config = { account: "person", fileId: spreadsheetId, directory, readOnly };
    return projectSync(config, driveTransport(actions, config));
  };
  return { open, hooks, grids, reads };
}

test("native archive preview leaves Drive intact and a verified move shrinks the cached handoffs", async (t) => {
  const { open, hooks, grids, reads } = await setup(t);
  const sync = open();
  const before = structuredClone(grids.Sessions);
  await sync.sync();
  assert.deepEqual(await sync.archive(), { moved: 502, remaining: 1, applied: false });
  assert.equal(hooks.writes, 0);
  assert.deepEqual(grids.Sessions, before);
  const moved = await sync.archive({ apply: true });
  assert.equal(moved.applied, true);
  assert.equal(moved.sync.pending, 0);
  assert.equal(hooks.writes, 1);
  assert.deepEqual(grids.Sessions, before.slice(0, 2));
  assert.deepEqual(grids[archived], [before[0], ...before.slice(2)]);
  assert.ok(reads.includes("'Session Archive'!A501:I503"));

  reads.length = 0;
  const restarted = open();
  const localHistory = { ...history, include_archive: false };
  assert.equal((await restarted.recall(localHistory, { offline: true })).total, 0);
  assert.equal((await restarted.resume({}, { offline: true })).checkpoint.id, "current");
  await assert.rejects(restarted.recall(history, { offline: true }), /online/);
  assert.equal(reads.length, 0);
  assert.equal((await restarted.resume()).checkpoint.id, "current");
  await restarted.recall({ kind: "decision", include_history: true });
  assert.ok(reads.length > 0 && !reads.some((r) => r.includes(archived)));
  const result = await restarted.recall(history);
  assert.equal(result.sync.includesArchive, true);
  assert.equal(result.records[0].id, history.id);
  assert.equal(result.records[0].current, false);
  assert.ok(reads.includes("'Session Archive'!A501:I503"));
  assert.equal((await restarted.recall(localHistory, { offline: true })).total, 0);
  assert.equal((await restarted.archive({ apply: true })).moved, 0);
  assert.equal(hooks.writes, 1);
});

test("a changed handoff on the second versionless read stops the move before writing", async (t) => {
  const { open, hooks, grids } = await setup(t);
  let layouts = 0;
  hooks.onLayout = () => {
    if (++layouts === 2) grids.Sessions.at(-1)![4] = "Edited in Sheets";
  };
  await assert.rejects(open().archive({ apply: true }), /changed before move/);
  assert.equal(hooks.writes, 0);
  assert.equal(grids.Sessions.at(-1)![4], "Edited in Sheets");
});

test("native archive refuses to acknowledge a mismatching post-move readback", async (t) => {
  const { open, hooks, grids } = await setup(t);
  await open().sync();
  hooks.afterMove = () => {
    grids[archived].at(-1)![4] = "Edited between move and verification";
  };
  await assert.rejects(open().archive({ apply: true }), /verification failed/);
  assert.equal(hooks.writes, 1);
  assert.equal((await open().status()).status, "empty");
});

test("a lost batch response invalidates only the old snapshot and retry does not move twice", async (t) => {
  const { open, hooks, grids } = await setup(t);
  await open().sync();
  hooks.afterMove = () => {
    throw new Error("Connection closed after remote commit.");
  };
  await assert.rejects(open().archive({ apply: true }), /batch_update_spreadsheet/);
  await assert.rejects(open().resume({}, { offline: true }), /Load this project/);
  const retry = await open().archive({ apply: true });
  assert.equal(retry.moved, 0);
  assert.equal(hooks.writes, 1);
  assert.equal(grids[archived].length, 503);
  assert.equal((await open().resume()).checkpoint.id, "current");
  assert.equal((await open().recall(history)).total, 1);
});

test("read-only users can preview, while unsent changes block archival and history reads", async (t) => {
  const { open, hooks, reads } = await setup(t);
  const reader = open(true);
  assert.equal((await reader.archive()).moved, 502);
  await assert.rejects(reader.archive({ apply: true }), /writer/);
  const writer = open();
  await writer.sync();
  await writer.save("Sessions", handoff("pending", 4), { offline: true });
  reads.length = 0;
  await assert.rejects(open().archive({ apply: true }), /pending/);
  await assert.rejects(reader.recall(history), /pending/);
  assert.equal((await writer.status()).pending, 1);
  assert.equal(reads.length, 0);
  assert.equal(hooks.writes, 0);
});

test("archive checks for unrelated data in column Z and notes beyond the first 500 rows", async (t) => {
  const { open, hooks, grids, reads } = await setup(t);
  const last = grids.Sessions.at(-1)!;
  const length = last.length;
  while (last.length < 25) last.push("");
  last.push("Keep me");
  await assert.rejects(open().archive({ apply: true }), /extra memory column/);
  assert.ok(reads.includes("'Sessions'!A501:Z504"));
  last.length = length;
  hooks.note = true;
  await assert.rejects(open().archive({ apply: true }), /literal text/);
  assert.equal(hooks.writes, 0);
});

test("a queued append cannot reuse an archived ID even in a different tab", async (t) => {
  const { open, hooks, reads } = await setup(t);
  const sync = open();
  await sync.archive({ apply: true });
  reads.length = 0;
  await sync.save(
    "Decisions",
    ["H501", "2026-11-09T12:00:00Z", "project", "accepted", "Use samples.", "Trial"],
    { offline: true },
  );
  await assert.rejects(open().onReconnect(), /already archived/);
  assert.equal((await sync.status()).pending, 1);
  assert.equal(hooks.writes, 1);
  assert.deepEqual(
    reads.filter((r) => r.includes(archived)),
    ["'Session Archive'!A1:A503"],
  );
});
