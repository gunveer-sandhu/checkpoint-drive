import assert from "node:assert/strict";
import test from "node:test";
import { GoogleStore } from "../src/google-store.js";
import { COLUMNS, TABS, type Project, type Row } from "../src/store.js";

const project: Project = {
  id: "file_1",
  name: "Atlas",
  url: "https://docs.google.com/spreadsheets/d/file_1/edit",
};
const row: Row = {
  id: "d17",
  created_at: "2026-10-03T11:00:00Z",
  kind: "decision",
  scope: "project",
  text: "=2+2",
  status: "accepted",
  source: "Minute 11",
  supersedes: "",
  next_action: "",
  open_questions: "",
};
const cells = COLUMNS.map((k) => row[k]);
function snapshot() {
  return {
    spreadsheetId: project.id,
    valueRanges: Object.values(TABS).map((title) => ({
      range: `${title}!A1:Z1000`,
      values: [[...COLUMNS] as string[]],
    })),
  };
}
const receipt = {
  spreadsheetId: project.id,
  updates: { updatedRows: 1, updatedData: { range: "'Decisions'!A2:I2", values: [cells.slice(0, 6)] } },
};

function mock(...responses: unknown[]) {
  const calls: { url: URL; method: string; body: any; options: RequestInit }[] = [];
  const store = new GoogleStore(
    async () => "fictional-bearer",
    async (input, options) => {
      calls.push({
        url: new URL(String(input)),
        method: options!.method!,
        options: options!,
        body: options?.body ? JSON.parse(String(options.body)) : null,
      });
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next instanceof Response ? next : Response.json(next);
    },
  );
  return { store, calls };
}

test("discovery queries marked native sheets only and follows empty pages", async () => {
  const { store, calls } = mock(
    { files: [], nextPageToken: "a?b" },
    { files: [{ id: "file_1", name: "PCK Memory — Atlas" }], nextPageToken: "c" },
    {
      files: [
        { id: "file_1", name: "PCK Memory — Atlas" },
        { id: "file_2", name: "Atlas" },
      ],
    },
  );
  const result = await store.listProjects();
  assert.deepEqual(result[0], project);
  assert.equal(result.length, 2); // Keep duplicate names for disambiguation, deduplicate file IDs.
  assert.equal(calls.length, 3);
  for (const { url, options } of calls) {
    assert.equal(url.origin, "https://www.googleapis.com");
    assert.equal(url.pathname, "/drive/v3/files");
    assert.match(url.searchParams.get("q")!, /properties has \{ key='pckMemory' and value='1' \}/);
    assert.match(
      url.searchParams.get("q")!,
      /trashed = false and mimeType = 'application\/vnd.google-apps.spreadsheet'/,
    );
    assert.equal(new Headers(options.headers).get("Authorization"), "Bearer fictional-bearer");
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
  }
  assert.equal(calls[1].url.searchParams.get("pageToken"), "a?b");
});

test("discovery fails when a result is incomplete or pagination loops", async () => {
  await assert.rejects(mock({ files: [], incompleteSearch: true }).store.listProjects(), /incomplete/);
  const page = { files: [], nextPageToken: "token" };
  await assert.rejects(mock(page, page).store.listProjects(), /repeated/);
});

const blank = [
  { id: project.id },
  { sheets: [{ properties: { sheetId: 2, title: "Sheet1" } }] },
  { spreadsheetId: project.id },
];
test("create registers only after initializing and verifying all seven tabs", async () => {
  const { store, calls } = mock(...blank, snapshot(), {
    id: project.id,
    properties: { pckMemory: "1" },
  });
  assert.deepEqual(await store.createProject("Atlas", "folder"), project);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["POST", "GET", "POST", "GET", "PATCH"],
  );
  assert.deepEqual(calls[0].body, {
    mimeType: "application/vnd.google-apps.spreadsheet",
    name: "PCK Memory — Atlas",
    parents: ["folder"],
  });
  assert.equal(calls[2].url.pathname, "/v4/spreadsheets/file_1:batchUpdate");
  const requests = calls[2].body.requests;
  const perTab = 3 + COLUMNS.length;
  assert.equal(requests.length, perTab * Object.keys(TABS).length);
  const ids = new Set();
  for (const [i, title] of Object.values(TABS).entries()) {
    const p = requests[i * perTab][i === 0 ? "updateSheetProperties" : "addSheet"].properties;
    assert.equal(p.title, title);
    assert.equal(p.gridProperties.frozenRowCount, 1);
    if (!i) assert.equal(p.sheetId, 2);
    ids.add(p.sheetId);
    const update = requests[i * perTab + 1].updateCells;
    assert.equal(update.start.sheetId, p.sheetId);
    assert.deepEqual(
      update.rows[0].values.map((v: any) => v.userEnteredValue.stringValue),
      COLUMNS,
    );
    const format = requests[i * perTab + 2].repeatCell.cell.userEnteredFormat;
    assert.equal(format.wrapStrategy, "WRAP");
    for (const j of COLUMNS.keys()) {
      const size = requests[i * perTab + j + 3].updateDimensionProperties;
      assert.equal(size.range.startIndex, j);
      assert.ok(size.properties.pixelSize > 100);
    }
  }
  assert.equal(ids.size, 7);
  assert.equal(calls[4].url.pathname, "/drive/v3/files/file_1");
  assert.deepEqual(calls[4].body, { properties: { pckMemory: "1" } });
});

test("never replaces a preexisting header in a newly created file", async () => {
  const { store, calls } = mock(blank[0], {
    sheets: [
      {
        properties: { sheetId: 0, title: "Sheet1" },
        data: [{ rowData: [{ values: [{ userEnteredValue: { stringValue: "Untouched" } }] }] }],
      },
    ],
  });
  await assert.rejects(store.createProject("Atlas"), /Expected a blank spreadsheet/);
  assert.equal(calls.length, 2);
});

test("a failed initialization reports the file and does not advertise or delete it", async () => {
  const { store, calls } = mock(...blank, { spreadsheetId: project.id, valueRanges: [] });
  await assert.rejects(store.createProject("Atlas"), /Creation unconfirmed.*file_1/);
  assert.equal(calls[0].body.parents, undefined);
  assert.equal(calls.length, 4);
});

test("batch read restores trailing blank fields, checks schema, and rejects incomplete reads", async () => {
  const ok = snapshot();
  ok.valueRanges[0].values.push(cells.slice(0, 6));
  const { store, calls } = mock(ok);
  assert.deepEqual(await store.read(project), [row]);
  assert.equal(calls[0].url.pathname, "/v4/spreadsheets/file_1/values:batchGet");
  assert.deepEqual(
    calls[0].url.searchParams.getAll("ranges"),
    Object.values(TABS).map((t) => `'${t}'`),
  );
  const extra = snapshot(),
    wrong = snapshot(),
    missing = snapshot(),
    empty = snapshot(),
    blankId = snapshot();
  extra.valueRanges[1].values[0].push("extra_column");
  wrong.valueRanges[0].values[0].reverse();
  missing.valueRanges.pop();
  empty.valueRanges[0].values.length = 0;
  blankId.valueRanges[0].values.push(["", "text"]);
  for (const invalid of [extra, wrong, missing, empty, blankId, { ...ok, spreadsheetId: "other" }]) {
    await assert.rejects(mock(invalid).store.read(project));
  }
});

test("append writes literal strings and verifies the returned row", async () => {
  const { store, calls } = mock(receipt);
  await store.append(project, row);
  const { url, body } = calls[0];
  assert.equal(
    decodeURIComponent(url.pathname),
    "/v4/spreadsheets/file_1/values/'Decisions'!A:I:append",
  );
  assert.equal(url.searchParams.get("valueInputOption"), "RAW");
  assert.equal(url.searchParams.get("insertDataOption"), "INSERT_ROWS");
  assert.equal(url.searchParams.get("includeValuesInResponse"), "true");
  assert.deepEqual(body.values, [cells]);
});

test("missing, failed and mismatched write receipts never retry or leak response text", async () => {
  for (const failure of [
    new Error("fictional-bearer"),
    new Response("fictional-bearer", { status: 403 }),
    new Response("bad json"),
    {},
    { ...receipt, spreadsheetId: "other" },
    {
      ...receipt,
      updates: { ...receipt.updates, updatedData: { range: "Decisions!A2:I2", values: [["other"]] } },
    },
  ]) {
    const { store, calls } = mock(failure, receipt);
    await assert.rejects(store.append(project, row), (error: Error) => {
      assert.match(error.message, /Append unconfirmed.*d17/);
      assert.doesNotMatch(error.message, /fictional-bearer/);
      return true;
    });
    assert.equal(calls.length, 1);
  }
});

test("default-valued blank tab ID may be omitted by the Sheets API", async () => {
  const { store, calls } = mock(
    blank[0],
    { sheets: [{ properties: { title: "Feuille 1" } }] },
    blank[2],
    snapshot(),
    { id: project.id, properties: { pckMemory: "1" } },
  );
  await store.createProject("Atlas");
  assert.equal(calls[2].body.requests[0].updateSheetProperties.properties.sheetId, 0);
});
