import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { heron } from "./hybrid-fixture.js";
import { COLUMNS, TABS } from "../src/store.js";

const { driveTransport } = await import(
  new URL("../skills/checkpoint-drive/scripts/sync-drive.mjs", import.meta.url).href
);
const options = { account: "person", fileId: "sheet", folderId: "base" };
function mock(hybrid = true) {
  const tables = hybrid
    ? heron(525)
    : Object.fromEntries(Object.values(TABS).map((t) => [t, [[...COLUMNS]]]));
  const meta = Object.entries(tables).map(([title, data], sheetId) => ({
    properties: {
      title,
      sheetId,
      gridProperties: { rowCount: Math.max(2, data.length), columnCount: data[0].length },
    },
  }));
  const file: Record<string, unknown> = {
    id: "sheet",
    title: "PCK Memory — Heron's desk",
    parent_ids: ["base"],
    mime_type: "application/vnd.google-apps.spreadsheet",
    modified_time: "2026-01-01T00:00:00Z",
  };
  const ranges: string[][] = [],
    search: string[] = [],
    batches: unknown[] = [];
  const response = (body: unknown) => ({ structuredContent: body });
  const actions = {
    get_profile: () => response({ id: "person", email: "owner@example.org" }),
    get_file_metadata: () => response(file),
    search: (req: { item_type: string; special_filter_query_str: string; page_token?: string }) => {
      search.push(req.special_filter_query_str);
      assert.equal(req.item_type, "document");
      return response(
        req.page_token ? { results: [file] } : { results: [], next_page_token: "next" },
      );
    },
    get_spreadsheet_metadata: () => response({ spreadsheetId: "sheet", sheets: meta }),
    get_spreadsheet_cells: (req: { spreadsheet_id: string; ranges: string[] }) => {
      ranges.push(req.ranges);
      const sheets = req.ranges.map((range) => {
        const [, title, first, col, last] = /^'(.+)'!A(\d+):([A-J])(\d+)$/.exec(range)!;
        const { properties } = meta.find((m) => m.properties.title === title)!;
        assert.ok(+last <= properties.gridProperties.rowCount);
        assert.ok(col.charCodeAt(0) - 64 <= properties.gridProperties.columnCount);
        const rowData = tables[title].slice(+first - 1, +last).map((row) => ({
          values: row.map((stringValue) => ({ userEnteredValue: { stringValue } })),
        }));
        return { properties, data: [{ startRow: +first - 1, rowData }] };
      });
      return response({ spreadsheetId: req.spreadsheet_id, sheets: sheets.reverse() });
    },
    batch_update_spreadsheet: (req: { requests: unknown[] }) => {
      batches.push(...req.requests);
      return response({ spreadsheetId: "sheet" });
    },
  };
  return { tables, meta, file, ranges, search, batches, actions };
}

test("native sync validates the account, exact live identity and version without trusting timestamps", async () => {
  const f = mock(),
    transport = driveTransport(f.actions, options);
  assert.equal(await transport.version(), null);
  assert.equal(f.search.length, 2);
  assert.ok(f.search[0].includes("trashed = false"));
  assert.ok(f.search[0].includes("Heron\\'s desk"));
  assert.ok(f.search[0].includes("'base' in parents"));
  Object.assign(f.file, { trashed: false, version: "9007199254740993123" });
  assert.equal(
    await driveTransport(f.actions, { ...options, account: "owner@example.org" }).version(),
    "9007199254740993123",
  );
  f.file.version = 9007199254740992;
  assert.equal(await transport.version(), null);
  assert.equal(f.search.length, 2);
  await assert.rejects(
    driveTransport(f.actions, { ...options, account: "other" }).version(),
    /account/,
  );
  await assert.rejects(
    driveTransport(f.actions, { ...options, folderId: "other" }).version(),
    /scope/,
  );
  f.file.trashed = true;
  await assert.rejects(transport.version(), /unavailable/);
});

test("native sync reads complete bounded snapshots, including rows after 500 and old layouts", async () => {
  for (const hybrid of [false, true]) {
    const f = mock(hybrid),
      tables = await driveTransport(f.actions, options).read();
    assert.equal(Object.keys(tables).length, hybrid ? 11 : 7);
    assert.deepEqual(
      tables.Facts.map((r: string[]) => r[0]),
      f.tables.Facts.map((r) => r[0]),
    );
    if (hybrid) {
      assert.deepEqual(f.ranges[1], ["'Facts'!A501:I529"]);
      assert.deepEqual(tables.Entities, f.tables.Entities);
      assert.deepEqual(tables.Relationships, f.tables.Relationships);
    }
  }
});

test("native sync rejects partial, nonliteral, gapped and misaligned snapshots", async () => {
  const f = mock(),
    transport = driveTransport(f.actions, options);
  const tab = f.meta.pop()!;
  await assert.rejects(transport.read(), /incomplete tab/);
  f.meta.push(tab);
  f.tables.Facts[499] = [];
  await assert.rejects(transport.read(), /Gap/);
  const bad = (data: object) =>
    driveTransport(
      { ...f.actions, get_spreadsheet_cells: () => ({ structuredContent: data }) },
      options,
    );
  await assert.rejects(bad({ spreadsheetId: "sheet", sheets: [] }).read(), /Incomplete grid/);
  await assert.rejects(bad({ truncated: true }).read(), /Unconfirmed/);
  const cells = f.actions.get_spreadsheet_cells;
  const malformed = (transform: (grid: Record<string, unknown>) => void) =>
    driveTransport(
      {
        ...f.actions,
        get_spreadsheet_cells: (req: Parameters<typeof cells>[0]) => {
          const r = cells(req);
          const body = r.structuredContent as {
            sheets: Array<{ data: Record<string, unknown>[] }>;
          };
          transform(body.sheets[0].data[0]);
          return r;
        },
      },
      options,
    );
  await assert.rejects(malformed((g) => (g.startColumn = 1)).read(), /Misaligned/);
  await assert.rejects(
    malformed(
      (g) => (g.rowData = [{ values: [{ userEnteredValue: { formulaValue: "=2" } }] }]),
    ).read(),
    /literal/,
  );
});

test("native writes are one verified literal append, never index writes or formulas", async () => {
  const f = mock(),
    row = ["D19", "2026-01-01T00:00:00Z", "project", "accepted", "=2+2", "Test"];
  await assert.rejects(driveTransport(f.actions, options).append("Decisions", row), /read-only/);
  const transport = driveTransport(f.actions, { ...options, readOnly: false });
  await assert.rejects(transport.append("Embeddings", row), /blocked/);
  await transport.append("Decisions", row);
  assert.equal(f.batches.length, 1);
  const append = (f.batches[0] as { appendCells: { sheetId: number } }).appendCells;
  assert.equal(append.sheetId, 0);
  assert.match(JSON.stringify(append), /"stringValue":"=2\+2"/);
  assert.doesNotMatch(JSON.stringify(append), /formulaValue/);
  await transport.append("Relationships", ["E1", "depends_on", "D19"]);
  assert.equal(f.batches.length, 2);
  f.file.capabilities = { canEdit: false };
  await assert.rejects(transport.append("Decisions", row), /permission/);
  f.file.capabilities = { canEdit: true };
  f.tables.Decisions[0][0] = "changed";
  await assert.rejects(transport.append("Decisions", row), /header/);
  assert.equal(f.batches.length, 2);
});

test("connector errors do not authorize stale cache use or relay upstream error details", async () => {
  const f = mock();
  const authError = driveTransport(
    {
      ...f.actions,
      get_profile() {
        throw Error("private");
      },
    },
    options,
  );
  await assert.rejects(authError.read(), /^Error: Drive connector failed at get_profile\.$/);
  const gone = driveTransport(
    { ...f.actions, search: () => ({ structuredContent: { results: [{ id: "different" }] } }) },
    options,
  );
  await assert.rejects(gone.version(), /unavailable/);
});

test("offline saves survive restart and reconcile through versionless native Drive actions", async (t) => {
  const { projectSync } = await import(
    new URL("../skills/checkpoint-drive/scripts/sync.mjs", import.meta.url).href
  );
  const directory = await mkdtemp(join(tmpdir(), "pck-native-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const f = mock(false);
  const config = { ...options, directory, readOnly: false };
  const actions = {
    ...f.actions,
    batch_update_spreadsheet(req: {
      requests: {
        appendCells: {
          sheetId: number;
          rows: { values: { userEnteredValue: { stringValue: string } }[] }[];
        };
      }[];
    }) {
      const { sheetId, rows } = req.requests[0].appendCells;
      const { properties } = f.meta.find((tab) => tab.properties.sheetId === sheetId)!;
      f.tables[properties.title].push(rows[0].values.map((c) => c.userEnteredValue.stringValue));
      properties.gridProperties.rowCount = f.tables[properties.title].length;
      return f.actions.batch_update_spreadsheet(req);
    },
  };
  const start = () => projectSync(config, driveTransport(actions, config));
  const first = start();
  await first.resume();
  const queued = await first.save(
    "Decisions",
    ["D20", "2026-01-01T00:00:00Z", "project", "accepted", "Only use fictional attendees.", "Test"],
    { offline: true },
  );
  assert.equal(queued.pending, 1);
  assert.equal(f.batches.length, 0);
  const restarted = start();
  await restarted.onReconnect();
  await restarted.onReconnect();
  assert.equal(f.batches.length, 1);
  assert.equal(f.tables.Decisions[1][0], "D20");
  f.tables.Decisions[1][4] = "Use generated names.";
  const refreshed = await restarted.resume();
  assert.equal(refreshed.apply[0].text, "Use generated names.");
  assert.equal(refreshed.sync.pending, 0);
});

test("host reconnect automatically drains staged work, and closing detaches listeners", async (t) => {
  const { linkedDrive } = await import(
    new URL("../integrations/connected.mjs", import.meta.url).href
  );
  const dir = await mkdtemp(join(tmpdir(), "pck-event-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const f = mock(false);
  f.file.version = "5";
  f.file.trashed = false;
  const events = new EventTarget();
  let notify!: (value: { pending: number; status: string }) => void;
  const reported = new Promise<{ pending: number; status: string }>(
    (resolve) => (notify = resolve),
  );
  const actions = {
    ...f.actions,
    batch_update_spreadsheet(req: {
      requests: {
        appendCells: { rows: { values: { userEnteredValue: { stringValue: string } }[] }[] };
      }[];
    }) {
      f.tables.Decisions.push(
        req.requests[0].appendCells.rows[0].values.map((c) => c.userEnteredValue.stringValue),
      );
      f.file.version = "6";
      return f.actions.batch_update_spreadsheet(req);
    },
  };
  const s = await linkedDrive(actions, {
    ...options,
    directory: dir,
    events,
    report: notify,
    readOnly: false,
  });
  const before = f.ranges.length;
  await s.resume();
  assert.equal(f.ranges.length, before);
  events.dispatchEvent(new Event("offline"));
  const result = await s.save("Decisions", [
    "D50",
    "2026-12-10T02:00:00Z",
    "project",
    "accepted",
    "Fictional data only.",
    "Test",
  ]);
  assert.equal(result.status, "pending");
  const queued = await s.readiness();
  assert.equal(queued.cache, "available");
  assert.equal(queued.sync, "pending");
  assert.equal(queued.pending, 1);
  assert.equal(queued.offline, true);
  assert.equal(f.ranges.length, before);
  assert.equal(f.batches.length, 0);
  events.dispatchEvent(new Event("online"));
  const sync = await reported;
  assert.equal(sync.status, "synced");
  assert.equal(sync.pending, 0);
  assert.equal((await s.readiness()).pending, 0);
  assert.equal(f.batches.length, 1);
  assert.equal((await s.resume()).apply[0].id, "D50");
  s.close();
  events.dispatchEvent(new Event("offline"));
  assert.equal(s.offline, false);
  assert.throws(() => s.resume(), /closed/);
  assert.throws(() => s.readiness(), /closed/);
});

test("linked lookups reuse a verified session and force refresh for direct changes or access errors", async (t) => {
  const { startAgentSync } = await import(
    new URL("../skills/checkpoint-drive/scripts/sync-agent.mjs", import.meta.url).href
  );
  const directory = await mkdtemp(join(tmpdir(), "pck-window-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const f = mock(false);
  const config = { ...options, directory };
  const first = await startAgentSync(f.actions, config);
  const initial = f.ranges.length;
  const cached = await first.resume();
  assert.equal(cached.sync.cacheHit, true);
  assert.equal(cached.sync.status, "cached");
  assert.equal(cached.sync.offline, false);
  assert.equal(f.ranges.length, initial);
  f.tables.Decisions.push([
    "D51",
    "2026-12-10T02:00:00Z",
    "project",
    "accepted",
    "A new rule.",
    "Test",
  ]);
  const fresh = await first.recall({ id: "D51" }, { fresh: true });
  assert.equal(fresh.records[0].text, "A new rule.");
  assert.equal(fresh.sync.cacheHit, false);
  const observed = f.ranges.length;
  assert.equal((await first.resume()).apply[0].id, "D51");
  assert.equal(f.ranges.length, observed);
  f.file.trashed = true;
  await assert.rejects(first.resume({}, { fresh: true }), /unavailable/);
  await assert.rejects(first.resume(), /unavailable/);
  first.close();
  f.file.trashed = false;
  const restarted = await startAgentSync(f.actions, { ...config, reuseMs: 0 });
  assert.ok(f.ranges.length > observed);
  assert.equal((await restarted.resume()).sync.cacheHit, false);
  restarted.close();
});

test("a verified append rereads only its tab and never marks the whole file current", async (t) => {
  const { projectSync } = await import(
    new URL("../skills/checkpoint-drive/scripts/sync.mjs", import.meta.url).href
  );
  const directory = await mkdtemp(join(tmpdir(), "pck-target-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const f = mock(false);
  const config = { ...options, directory, readOnly: false, reuseMs: 60_000 };
  const writer = projectSync(
    config,
    driveTransport(
      {
        ...f.actions,
        batch_update_spreadsheet(req: { requests: unknown[] }) {
          f.ranges.length = 0;
          f.tables.Decisions.push(change);
          f.tables.Facts.push([
            "F4",
            "2026-12-11T03:00:00Z",
            "project",
            "confirmed",
            "Another edit.",
            "Test",
          ]);
          return f.actions.batch_update_spreadsheet(req);
        },
      },
      config,
    ),
  );
  const change = ["D50", "2026-12-10T02:00:00Z", "project", "accepted", "Use samples.", "Test"];
  await writer.sync();
  const receipt = await writer.save("Decisions", change);
  assert.equal(receipt.pending, 0);
  assert.equal(receipt.version, null);
  assert.equal(receipt.verifiedTab, "Decisions");
  assert.deepEqual(f.ranges, [["'Decisions'!A1:I2"]]);
  assert.equal((await writer.recall({ id: "F4" })).records[0].text, "Another edit.");
});

test("a transient read can retry once, an uncertain write is never replayed", async () => {
  const f = mock(false);
  const uncertain = { isError: true, content: [{ type: "text", text: "Internal error" }] };
  let reads = 0,
    writes = 0;
  const remote = driveTransport(
    {
      ...f.actions,
      get_spreadsheet_cells(req: Parameters<typeof f.actions.get_spreadsheet_cells>[0]) {
        return ++reads === 1 ? uncertain : f.actions.get_spreadsheet_cells(req);
      },
      batch_update_spreadsheet() {
        writes++;
        return uncertain;
      },
    },
    { ...options, readOnly: false },
  );
  await remote.read();
  assert.equal(reads, 2);
  await assert.rejects(
    remote.append("Decisions", [
      "D7",
      "2026-12-01T00:00:00Z",
      "project",
      "accepted",
      "Example",
      "Trial",
    ]),
    /Unconfirmed/,
  );
  assert.equal(writes, 1);
});
