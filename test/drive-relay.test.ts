import assert from "node:assert/strict";
import test from "node:test";
import { ConnectorStore } from "../src/connector-store.js";
import { COLUMNS, TABS } from "../src/store.js";

// Exercise the exact standalone ES module a host imports from the package.
type Request = { method: string; args: Record<string, unknown> };
type Relay = (request: Request) => Promise<unknown>;
const { createDriveRelay } = (await import(
  new URL("../integrations/drive-relay.mjs", import.meta.url).href
)) as {
  createDriveRelay(api: object, options?: { folderId?: string; readOnly?: boolean }): Relay;
};

const prefix = "PCK Memory — ";
const folderId = "folder_123";
const id = "sheet_123";
const mimeType = "application/vnd.google-apps.spreadsheet";
const name = prefix + "Atlas";
const url = `https://docs.google.com/spreadsheets/d/${id}/edit`;
const file = { id, mimeType, name, parents: [folderId], url };
const search = { method: "search", args: { prefix, folderId } };
const create = { method: "create", args: { name, folderId } };
const read = { method: "read", args: { id, tabs: Object.values(TABS) } };
const page = { files: [file], nextPageToken: null, incompleteSearch: false };

function properties(title: string, sheetId: number) {
  return {
    title,
    ...(sheetId ? { sheetId } : {}), // The first tab's zero ID may be omitted.
    gridProperties: { rowCount: 70, columnCount: 26, frozenRowCount: 1 },
  };
}

const sheets = Object.values(TABS).map((t, i) => ({ properties: properties(t, i) }));
const meta = { spreadsheetId: id, spreadsheetUrl: url, sheets };
const row = (cells: readonly string[]) => ({
  values: cells.map((stringValue) => ({ userEnteredValue: { stringValue } })),
});

test("relay searches only in scope, follows even an empty page, and skips partial title matches", async () => {
  const calls: [string, string | undefined][] = [];
  const token = "opaque+/=";
  const dispatch = createDriveRelay(
    {
      async search(q: string, next?: string) {
        calls.push([q, next]);
        return next
          ? { ...page, files: [file, { ...file, id: "copy", name: "Copy of " + name }] }
          : { files: [], nextPageToken: token };
      },
    },
    { folderId },
  );
  assert.deepEqual(await dispatch(search), { files: [{ id, name, url }], complete: true });
  assert.deepEqual(
    calls.map(([, t]) => t),
    [undefined, token],
  );
  for (const [q] of calls) {
    assert.ok(q.includes("trashed = false"));
    assert.ok(q.includes(`mimeType = '${mimeType}'`));
    assert.ok(q.includes(`name contains '${prefix}'`));
    assert.ok(q.includes(`'${folderId}' in parents`));
  }
  await assert.rejects(dispatch({ method: "read", args: { ...read.args, id: "copy" } }), /Unknown/);
  await assert.rejects(dispatch({ method: "search", args: { prefix } }), /scope/i);
  await assert.rejects(dispatch({ method: "search", args: { folderId, prefix: "Other" } }), /scope/i);
  assert.equal(calls.length, 2);
});

test("relay refuses partial pages, a looping page token, the wrong folder and non-Sheets files", async () => {
  for (const result of [
    { ...page, incompleteSearch: true },
    { nextPageToken: "no-files" },
    { ...page, nextPageToken: "loop" },
    { files: [{ ...file, parents: ["another"] }] },
    { files: [{ ...file, mimeType: "application/vnd.google-apps.document" }] },
  ]) {
    const dispatch = createDriveRelay({ search: async () => result }, { folderId });
    await assert.rejects(dispatch(search), /incomplete|duplicate|scope/i);
  }
});

function pagedFixture(hasGap: boolean) {
  const ranges: string[][] = [];
  const mixed = structuredClone(sheets);
  mixed[0].properties.gridProperties.rowCount = 503;
  const decision = (n: number) =>
    row([`d${n}`, "2026-12-12T10:00:00Z", "project", "accepted", "=1+2", "Meeting"]);
  const dispatch = createDriveRelay(
    {
      search: async () => page,
      metadata: async () => ({ ...meta, sheets: mixed }),
      async cells(requestedId: string, block: string[]) {
        assert.equal(requestedId, id);
        ranges.push(block);
        if (ranges.length === 1) {
          return {
            spreadsheetId: id,
            sheets: mixed
              .map((sheet, i) => ({
                ...sheet,
                data: [
                  {
                    rowData: [
                      row(COLUMNS),
                      ...(i === 0
                        ? Array.from({ length: 499 }, (_, n) => (n === 498 && hasGap ? {} : decision(n)))
                        : [{}]),
                    ],
                  },
                ],
              }))
              .reverse(),
          };
        }
        return {
          spreadsheetId: id,
          sheets: [{ ...mixed[0], data: [{ startRow: 500, rowData: [decision(499)] }] }],
        };
      },
    },
    { folderId, readOnly: true },
  );
  const store = new ConnectorStore((method, args) => dispatch({ method, args }), folderId);
  return { store, ranges };
}

test("relay and ConnectorStore read seven out-of-order tabs with different grid heights", async () => {
  const { store, ranges } = pagedFixture(false);
  const [project] = await store.listProjects();
  const rows = await store.read(project);
  assert.equal(rows.length, 500);
  assert.equal(rows[499].id, "d499");
  assert.equal(rows[499].text, "=1+2");
  assert.equal(rows[499].kind, "decision");
  assert.deepEqual(ranges, [
    Object.values(TABS).map((t, i) => `'${t}'!A1:J${i === 0 ? 500 : 70}`),
    ["'Decisions'!A501:J503"],
  ]);
});

test("a blank row 500 cannot hide a decision on row 501", async () => {
  const { store, ranges } = pagedFixture(true);
  const [project] = await store.listProjects();
  await assert.rejects(store.read(project), /Gap in memory rows/);
  assert.deepEqual(ranges[1], ["'Decisions'!A501:J503"]);
});

test("relay rejects missing metadata, incomplete or offset grids and non-text inputs", async () => {
  const grid = (cell: object) => ({ rowData: [{ values: [cell] }] });
  for (const [metadata, data] of [
    [{ ...meta, spreadsheetId: "other" }, {}],
    [{ ...meta, sheets: sheets.slice(1) }, {}],
    [meta, { spreadsheetId: id, sheets: [] }],
    ...[
      { startRow: 12 },
      grid({ userEnteredValue: { formulaValue: "=1+2" } }),
      grid({ userEnteredValue: { numberValue: 3 } }),
      grid({ dataValidation: {} }),
      grid({ chipRuns: [{ startIndex: 0 }] }),
    ].map((block) => [
      meta,
      { spreadsheetId: id, sheets: sheets.map((s) => ({ ...s, data: [block] })) },
    ]),
  ]) {
    const dispatch = createDriveRelay(
      {
        search: async () => page,
        metadata: async () => metadata,
        cells: async () => data,
      },
      { folderId },
    );
    await dispatch(search);
    await assert.rejects(dispatch(read), /metadata|missing|literal|misaligned/i);
  }
});

test("read-only relay blocks creation and appends even after valid discovery and a complete read", async () => {
  let writes = 0;
  const dispatch = createDriveRelay(
    {
      search: async () => page,
      metadata: async () => meta,
      cells: async () => ({
        spreadsheetId: id,
        sheets: sheets.map((s) => ({ ...s, data: [{ rowData: [row(COLUMNS)] }] })),
      }),
      batch: async () => writes++,
      create: async () => writes++,
    },
    { folderId, readOnly: true },
  );
  await assert.rejects(dispatch(read), /Unknown/);
  await assert.rejects(dispatch(create), /not permitted/i);
  await dispatch(search);
  await dispatch(read);
  const requests = [{ appendCells: { sheetId: 0, rows: [row(["d1"])], fields: "userEnteredValue" } }];
  await assert.rejects(dispatch({ method: "batch", args: { id, requests } }), /disabled/i);
  assert.equal(writes, 0);
});

test("writable relay initializes a fresh tab once, then appends and reads back literal text", async () => {
  let initialized = false;
  const first = { properties: properties("Sheet1", 0) };
  const stored: Array<ReturnType<typeof row>> = [row(COLUMNS)];
  const dispatch = createDriveRelay(
    {
      async create(title: string, type: string, parent?: string) {
        assert.deepEqual([title, type, parent], [name, mimeType, folderId]);
        return { id, name, url };
      },
      metadata: async () => (initialized ? meta : { spreadsheetId: id, sheets: [first] }),
      async cells() {
        if (!initialized) return { spreadsheetId: id, sheets: [{ ...first, data: [{}] }] };
        return {
          spreadsheetId: id,
          sheets: sheets.map((s, i) => ({
            ...s,
            data: [{ rowData: i === 0 ? stored : [row(COLUMNS)] }],
          })),
        };
      },
      async batch(target: string, requests: Record<string, any>[]) {
        assert.equal(target, id);
        if (!initialized) {
          assert.equal(requests[0].updateSheetProperties.properties.title, "Decisions");
          initialized = true;
        } else {
          assert.equal(requests.length, 1);
          const append = requests[0].appendCells;
          assert.equal(append.sheetId, 0);
          stored.push(...append.rows);
        }
        return { spreadsheetId: id, replies: requests.map(() => ({})) };
      },
    },
    { folderId },
  );
  const store = new ConnectorStore((method, args) => dispatch({ method, args }), folderId);
  const project = await store.createProject("Atlas");
  await assert.rejects(dispatch({ method: "metadata", args: { id } }), /newly created/);
  const decision = {
    kind: "decision" as const,
    id: "d1",
    created_at: "2026-12-12T10:00:00Z",
    scope: "project",
    status: "accepted",
    text: "=1+2",
    source: "Minutes",
    supersedes: "",
    next_action: "",
    open_questions: "",
  };
  await store.append(project, decision);
  assert.deepEqual(await store.read(project), [decision]);
});
