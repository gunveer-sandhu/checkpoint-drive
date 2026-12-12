import assert from "node:assert/strict";
import test from "node:test";
import { ConnectorStore } from "../src/connector-store.js";
import { demoStore } from "../src/demo.js";
import { GoogleStore } from "../src/google-store.js";
import { HYBRID_HEADERS } from "../src/hybrid.js";
import { Memory } from "../src/memory.js";
import { COLUMNS, TABS } from "../src/store.js";

const id = "mock_sheet";
const file = {
  id,
  name: "PCK Memory — Atlas",
  url: "https://docs.google.com/spreadsheets/d/mock_sheet/edit",
  mimeType: "application/vnd.google-apps.spreadsheet",
};
const args = { project: "Atlas", task: "walkthrough", hybrid: true, scope: "demo", limit: 1 };
const row = (id: string, text: string, scope = "project", replaces = "") => [
  id,
  "2026-09-01T12:00:00Z",
  scope,
  "accepted",
  text,
  "Minutes",
  replaces,
];

function fixture() {
  const data: Record<string, string[][]> = {};
  for (const title of Object.values(TABS)) data[title] = [[...COLUMNS]];
  for (const [title, header] of Object.entries(HYBRID_HEADERS)) data[title] = [[...header]];
  data.Decisions.push(
    row("old", "Use real accounts"),
    row("D1", "Use synthetic accounts", "project", "old"),
    row("D2", "Keep the default language"),
    row("D3", "A different work area", "private"),
  );
  data.Facts.push(["F1", "2026-09-01T12:00:00Z", "demo", "confirmed", "Demo setup", "Guide"]);
  data.Entities.push(["E1", "Product demo", "walkthrough", "demo"]);
  data.Relationships.push(
    ["E1", "uses", "F1"],
    ["F1", "governed_by", "D1"],
    ["E1", "related_to", "old"],
  );
  return data;
}

function portion(data: Record<string, string[][]>, range: string) {
  const [, title, from, first, to, last] = /^'([\w ]+)'!([A-Z])(\d+):([A-Z])(\d*)$/.exec(range)!;
  const startRow = Number(first) - 1;
  const startColumn = from.charCodeAt(0) - 65;
  const values = data[title].slice(startRow, Number(last || 50)).map((row) => {
    const cells = row.slice(startColumn, to.charCodeAt(0) - 64);
    while (cells.length && !cells.at(-1)) cells.pop();
    return cells;
  });
  while (values.length && !values.at(-1)!.length) values.pop();
  return { title, startRow, startColumn, values };
}

test("hybrid mode needs a task and warns when the host lacks range reads", async () => {
  const memory = new Memory(await demoStore());
  await assert.rejects(memory.run("resume_project", { project: "Atlas", hybrid: true }), /task/);
  const result = await memory.run("resume_project", args);
  assert.ok("apply" in result && result.apply.length && "warning" in result);
  assert.match(result.warning!, /Hybrid retrieval unavailable/);
});

test("connected hybrid resume reads only current scoped bodies and ranks by an alias", async () => {
  const { createDriveRelay } = await import(
    new URL("../integrations/drive-relay.mjs", import.meta.url).href
  );
  const data = fixture();
  const calls: string[] = [];
  const meta = Object.keys(data).map((title, sheetId) => ({
    properties: { title, sheetId, gridProperties: { rowCount: 50 } },
  }));
  const relay = createDriveRelay(
    {
      search: async () => ({ files: [file] }),
      metadata: async () => ({ spreadsheetId: id, sheets: meta }),
      async cells(spreadsheetId: string, ranges: string[]) {
        calls.push(...ranges);
        const sheets = ranges.map((range) => {
          const { title, startRow, startColumn, values } = portion(data, range);
          return {
            ...meta.find((s) => s.properties.title === title),
            data: [
              {
                startRow,
                startColumn,
                rowData: values.map((cells) => ({
                  values: cells.map((stringValue) => ({ userEnteredValue: { stringValue } })),
                })),
              },
            ],
          };
        });
        return { spreadsheetId, sheets: sheets.reverse() };
      },
    },
    { readOnly: true },
  );
  const store = new ConnectorStore((method, args) => relay({ method, args }), undefined, true);
  const result = await new Memory(store).run("resume_project", args);
  assert.ok("retrieval" in result && "apply" in result);
  assert.equal(result.retrieval.graphLinks, 2);
  assert.equal(result.apply[0].id, "D1");
  assert.equal(result.total, 3);
  assert.deepEqual(
    calls.filter((r) => /!A[2-9]\d*:J/.test(r)),
    ["'Decisions'!A3:J4", "'Facts'!A2:J2"],
  );
  assert.ok(calls.includes("'Search Index'!A1:C50"));
  assert.ok(calls.includes("'Embeddings'!A1:D50"));
  await assert.rejects(
    relay({ method: "ranges", args: { id, ranges: ["'Embeddings'!G2:G"] } }),
    /Unexpected/,
  );
});

test("a changing index triggers one full hybrid read and a missing tab remains an error", async () => {
  const data = fixture();
  let reads = 0;
  const store = new GoogleStore(
    async () => "fake",
    async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/drive/v3/files") return Response.json({ files: [file] });
      const ranges = url.searchParams.getAll("ranges");
      if (++reads === 2) data.Decisions.push(row("D4", "New choice", "project", "D1"));
      if (reads === 3) assert.equal(ranges.length, 11);
      if (reads > 3 && ranges.includes("'Search Index'!A1:C"))
        return new Response("", { status: 400 });
      return Response.json({
        spreadsheetId: id,
        valueRanges: ranges.map((range) => ({ range, values: portion(data, range).values })),
      });
    },
  );
  const result = await new Memory(store).run("resume_project", { ...args, limit: 10 });
  assert.ok("apply" in result && "retrieval" in result);
  assert.deepEqual(result.apply.map((r) => r.id).sort(), ["D2", "D4"]);
  assert.equal(reads, 3);
  await assert.rejects(new Memory(store).run("resume_project", args), /Google API error 400/);
});
