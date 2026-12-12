import assert from "node:assert/strict";
import { test } from "node:test";
import { initializeHybridTabs, indexRequests } from "../src/hybrid-layout.js";
import { TABS } from "../src/store.js";

const base = Object.values(TABS).map((title, i) => ({ sheetId: i * 2, title, rowCount: 1000 }));
const sheets = [
  ...base,
  { sheetId: 1, title: "Entities", rowCount: 10 },
  { sheetId: 3, title: "Relationships", rowCount: 10 },
  { sheetId: 5, title: "Search Index", rowCount: 5 },
  { sheetId: 7, title: "Embeddings", rowCount: 2 },
];
const empty = {
  "Search Index": [["id", "fingerprint", "keywords"]],
  Embeddings: [["id", "fingerprint", "model", "vector"]],
};
const search = ["D-1", "key1", "first"];
const vector = ["D-1", "key1", "model", "vector"];
const snapshot = {
  "Search Index": [...empty["Search Index"], search],
  Embeddings: [...empty.Embeddings, vector],
};

test("opt-in tabs use free IDs and leave every existing tab untouched", () => {
  const { requests } = initializeHybridTabs([...base, { sheetId: 1, title: "Other" }]);
  const headers = {
    Entities: ["id", "name", "aliases", "scope"],
    Relationships: ["from", "relationship", "to"],
    "Search Index": empty["Search Index"][0],
    Embeddings: empty.Embeddings[0],
  };
  const seen = new Map<number, string[]>();
  for (const request of requests as Record<string, any>[]) {
    assert.equal(Object.keys(request).length, 1);
    const [operation] = Object.keys(request);
    const body = request[operation];
    if (operation === "addSheet") {
      const { title, sheetId, gridProperties } = body.properties;
      const header = headers[title as keyof typeof headers];
      assert.ok(header);
      assert.ok(!seen.has(sheetId) && sheetId !== 1 && !base.some((s) => s.sheetId === sheetId));
      assert.equal(gridProperties.columnCount, header.length);
      assert.equal(gridProperties.frozenRowCount, 1);
      seen.set(sheetId, header);
    } else if (operation === "updateCells") {
      assert.equal(body.start.rowIndex, 0);
      assert.deepEqual(
        body.rows[0].values.map((v: any) => v.userEnteredValue.stringValue),
        seen.get(body.start.sheetId),
      );
    } else {
      assert.ok(seen.has(body.range.sheetId));
      if (operation === "repeatCell" && seen.get(body.range.sheetId)?.includes("vector"))
        assert.equal(body.cell.userEnteredFormat.wrapStrategy, "CLIP");
      if (operation === "updateDimensionProperties") assert.ok(body.properties.pixelSize > 0);
    }
  }
  assert.deepEqual([...seen.values()], Object.values(headers));
});

test("refuse partial installs, missing base tabs, name and ID collisions", () => {
  assert.throws(() => initializeHybridTabs(base.slice(1)), /Missing memory/);
  assert.throws(() => initializeHybridTabs(sheets), /already exists/);
  assert.throws(
    () => initializeHybridTabs([...base, { sheetId: 1, title: "embeddings" }]),
    /exists/,
  );
  assert.throws(() => initializeHybridTabs([...base, { sheetId: 0, title: "Other" }]), /duplicate/);
});

test("incremental refresh coalesces changed rows and grows only the necessary grid", () => {
  const after = {
    "Search Index": [...snapshot["Search Index"], ["D-2", "key2", "=1+1"], ["D-3", "key3", "last"]],
    Embeddings: [...snapshot.Embeddings, ["D-2", "key2", "model", "+base64"]],
  };
  const literal = (stringValue: string) => ({ userEnteredValue: { stringValue } });
  assert.deepEqual(indexRequests(sheets, snapshot, after).requests, [
    {
      updateCells: {
        start: { sheetId: 5, rowIndex: 2, columnIndex: 0 },
        rows: after["Search Index"].slice(2).map((values) => ({ values: values.map(literal) })),
        fields: "userEnteredValue",
      },
    },
    { appendDimension: { sheetId: 7, dimension: "ROWS", length: 1 } },
    {
      updateCells: {
        start: { sheetId: 7, rowIndex: 2, columnIndex: 0 },
        rows: [{ values: after.Embeddings[2].map(literal) }],
        fields: "userEnteredValue",
      },
    },
  ]);
  assert.deepEqual(indexRequests(sheets, snapshot, structuredClone(snapshot)).requests, []);
});

test("shorter output clears only old generated data, preserving headers and formatting", () => {
  const { requests } = indexRequests(sheets, snapshot, empty);
  assert.deepEqual(
    requests,
    [
      [5, 3],
      [7, 4],
    ].map(([sheetId, endColumnIndex]) => ({
      repeatCell: {
        range: { sheetId, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 0, endColumnIndex },
        cell: {},
        fields: "userEnteredValue",
      },
    })),
  );
});

test("refuse stale sheet metadata or corrupt snapshots before constructing a batch", () => {
  assert.throws(() => indexRequests(base, snapshot, empty), /metadata/);
  assert.throws(() => indexRequests([...sheets, sheets[0]], snapshot, empty), /duplicate/);
  assert.throws(() => indexRequests(sheets, { ...snapshot, Embeddings: [] }, empty), /header/);
  assert.throws(
    () => indexRequests(sheets, snapshot, { ...empty, Embeddings: [["id"]] }),
    /header/,
  );
  assert.throws(
    () =>
      indexRequests(sheets, snapshot, {
        ...empty,
        "Search Index": [...snapshot["Search Index"], search],
      }),
    /duplicate/,
  );
  assert.throws(
    () =>
      indexRequests(
        sheets,
        { ...snapshot, Embeddings: [...snapshot.Embeddings, ["D-2", "key2", "model", "vector"]] },
        empty,
      ),
    /metadata/,
  );
});

test("normalize omitted trailing keywords and blank grid padding without hiding interior gaps", () => {
  const before = {
    ...snapshot,
    "Search Index": [...empty["Search Index"], ["D-1", "key1"], [], []],
  };
  const after = { ...snapshot, "Search Index": [...empty["Search Index"], ["D-1", "key1", ""]] };
  const copy = structuredClone(before);
  assert.deepEqual(indexRequests(sheets, before, after).requests, []);
  assert.deepEqual(before, copy);
  before["Search Index"].push(["D-2", "key2", "unexpected"]);
  assert.throws(() => indexRequests(sheets, before, after), /Invalid/);
});
