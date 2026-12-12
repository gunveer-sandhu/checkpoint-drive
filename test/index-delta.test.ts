import assert from "node:assert/strict";
import test from "node:test";
import { HYBRID_HEADERS, MODEL_ID } from "../src/hybrid.js";

const { readIndexDelta } = await import(
  new URL("../skills/checkpoint-drive/scripts/index-delta.mjs", import.meta.url).href
);

type Tables = Record<string, string[][]>;
type Cell = { userEnteredValue?: { stringValue?: string; formulaValue?: string } };
type Grid = { startRow: number; startColumn: number; rowData: { values: Cell[] }[] };
type Sheet = { properties: { title: string; sheetId: number }; data: Grid[] };
const vector = (i: number) => Buffer.alloc(384, i % 100).toString("base64");

function setup(count = 5, padding = 0) {
  const titles = ["Search Index", "Embeddings"];
  const tabs = titles.map((title, id) => ({
    title,
    id,
    height: count + 1 + padding,
    end: id ? "E" : "D",
  }));
  const previous: Tables = Object.fromEntries(titles.map((t) => [t, [[...HYBRID_HEADERS[t]]]]));
  for (let i = 1; i <= count; i++) {
    previous["Search Index"].push(["D" + i, "fp" + i, "word" + i]);
    previous.Embeddings.push(["D" + i, "fp" + i, MODEL_ID, vector(i)]);
  }
  const live = structuredClone(previous);
  const calls: string[][] = [];
  const cells = async (ranges: string[]) => {
    calls.push(ranges);
    const sheets = new Map<string, Sheet>();
    for (const range of ranges) {
      const [, title, left, first, right, end] = /^'(.+)'!([A-E])(\d+):([A-E])(\d+)$/.exec(range)!;
      const tab = tabs.find((t) => t.title === title)!;
      assert.ok(Number(end) <= tab.height && right <= tab.end);
      const startRow = Number(first) - 1;
      const startColumn = left.charCodeAt(0) - 65;
      const rowData = live[title].slice(startRow, Number(end)).map((row) => ({
        values: row
          .slice(startColumn, right.charCodeAt(0) - 64)
          .map((stringValue) => (stringValue ? { userEnteredValue: { stringValue } } : {})),
      }));
      while (rowData.length && !rowData.at(-1)!.values.length) rowData.pop();
      const sheet = sheets.get(title) ?? { properties: { title, sheetId: tab.id }, data: [] };
      sheet.data.unshift({ startRow, startColumn, rowData });
      sheets.set(title, sheet);
    }
    return { sheets: Array.from(sheets.values()).reverse() };
  };
  return { previous, live, calls, options: { tabs, previous, cells } };
}

test("unchanged descending marker scan reuses generated columns by ID, independent of order", async () => {
  const f = setup(3, 3);
  f.live.Embeddings.splice(1, 3, f.live.Embeddings[3], f.live.Embeddings[1]);
  f.live["Search Index"].splice(2, 1);
  const result = await readIndexDelta(f.options);
  assert.deepEqual(result, f.live);
  assert.notEqual(result.Embeddings[1], f.previous.Embeddings[3]);
  assert.deepEqual(f.calls, [
    [
      "'Search Index'!A1:D1",
      "'Search Index'!A2:B7",
      "'Search Index'!D2:D7",
      "'Embeddings'!A1:E1",
      "'Embeddings'!A2:C7",
      "'Embeddings'!E2:E7",
    ],
  ]);
});

test("coalesces only changed adjacent payloads and rechecks markers after pulling", async () => {
  const f = setup(5, 1);
  f.live.Embeddings[1][2] = "different-encoder";
  f.live.Embeddings[2][1] = "new-fingerprint";
  f.live.Embeddings[2][3] = vector(22);
  f.live["Search Index"][2] = ["D2", "new-fingerprint", "barracuda"];
  f.live["Search Index"].push(["D6", "fp6", "band"]);
  f.live.Embeddings.push(["D6", "fp6", MODEL_ID, vector(6)]);
  assert.deepEqual(await readIndexDelta(f.options), f.live);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(f.calls[1], [
    "'Search Index'!A3:D3",
    "'Search Index'!A7:D7",
    "'Embeddings'!A2:E3",
    "'Embeddings'!A7:E7",
  ]);
  assert.deepEqual(f.calls[0], f.calls[2]);
});

test("blank fingerprints, an invalid local vector or a duplicate cache key prevent reuse", async () => {
  const f = setup(5);
  f.live.Embeddings[1][1] = "";
  f.previous.Embeddings[2][3] = "bad";
  f.previous.Embeddings[3][3] = Buffer.alloc(384, 128).toString("base64");
  f.previous.Embeddings.push(f.previous.Embeddings[4]);
  f.live["Search Index"][1] = ["D1"];
  assert.deepEqual(await readIndexDelta(f.options), f.live);
  assert.deepEqual(f.calls[1], ["'Search Index'!A2:D2", "'Embeddings'!A2:E5"]);
});

test("batches >500 generated rows and follows marker pages after row 2001", async () => {
  const f = setup(2003);
  f.previous.Embeddings.splice(1, 501);
  f.live["Search Index"][2003][1] = "changed";
  assert.deepEqual(await readIndexDelta(f.options), f.live);
  assert.deepEqual(f.calls[1], [
    "'Search Index'!A2002:B2004",
    "'Search Index'!D2002:D2004",
    "'Embeddings'!A2002:C2004",
    "'Embeddings'!E2002:E2004",
  ]);
  assert.deepEqual(f.calls[2], ["'Search Index'!A2004:D2004"]);
  assert.deepEqual(f.calls[3], ["'Embeddings'!A2:E501"]);
  assert.deepEqual(f.calls[4], ["'Embeddings'!A502:E502"]);
  assert.deepEqual(f.calls.slice(5), f.calls.slice(0, 2));
});

test("a blank index or exact-width grid needs no out-of-bounds reads", async () => {
  const f = setup(0);
  f.options.tabs[0].end = "C";
  f.options.tabs[1].end = "D";
  assert.deepEqual(await readIndexDelta(f.options), f.live);
  assert.deepEqual(f.calls, [["'Search Index'!A1:C1", "'Embeddings'!A1:D1"]]);
});

test("rejects gapped, duplicate, malformed and extended live rows", async () => {
  const corruptions: ((data: Tables) => void)[] = [
    (data) => {
      data.Embeddings[0][3] = "renamed";
    },
    (data) => {
      data.Embeddings[2] = [];
    },
    (data) => {
      data["Search Index"][1][0] = "D2";
    },
    (data) => {
      data.Embeddings[1][0] = "";
    },
    (data) => {
      data["Search Index"][3].push("rogue");
    },
  ];
  for (const corrupt of corruptions) {
    const f = setup();
    corrupt(f.live);
    await assert.rejects(readIndexDelta(f.options), /header|Gap|duplicate|column/);
  }
});

test("rejects partial, misaligned and formula-bearing grid responses", async () => {
  for (const failure of ["sheet", "origin", "missing", "duplicate", "formula", "truncated"]) {
    const f = setup();
    const cells = async (ranges: string[]) => {
      const { sheets } = await f.options.cells(ranges);
      const sheet = sheets[0];
      if (failure === "sheet") sheet.properties.sheetId++;
      if (failure === "origin") sheet.data[0].startColumn++;
      if (failure === "missing") sheet.data.pop();
      if (failure === "duplicate") sheet.data.push(sheet.data[1]);
      if (failure === "formula")
        sheet.data[1].rowData[0].values[1].userEnteredValue = { formulaValue: "=1" };
      return { sheets, truncated: failure === "truncated" };
    };
    await assert.rejects(readIndexDelta({ ...f.options, cells }), /grid|literal/);
  }
});

test("detects a change in a fetched row or an unrelated cached row without file versions", async () => {
  for (const during of ["payload", "recheck"]) {
    const f = setup();
    f.live.Embeddings[1][1] = "new";
    const cells = async (ranges: string[]) => {
      const result = await f.options.cells(ranges);
      if (f.calls.length === 1 && during === "payload") f.live.Embeddings[1][1] = "newer";
      if (f.calls.length === 2 && during === "recheck") f.live["Search Index"][2][1] = "changed";
      return result;
    };
    await assert.rejects(readIndexDelta({ ...f.options, cells }), /changed during sync/);
  }
});

test("rechecks multipage markers when only cached payloads are involved", async () => {
  const f = setup(4, 2000);
  const cells = async (ranges: string[]) => {
    const result = await f.options.cells(ranges);
    if (f.calls.length === 1) f.live.Embeddings[1][1] = "concurrent";
    return {
      sheets: result.sheets.flatMap((s) =>
        s.data.map((grid) => ({ properties: s.properties, data: [grid] })),
      ),
    };
  };
  await assert.rejects(readIndexDelta({ ...f.options, cells }), /changed during sync/);
  assert.equal(f.calls.length, 4);
});
