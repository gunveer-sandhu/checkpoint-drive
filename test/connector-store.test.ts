import assert from "node:assert/strict";
import test from "node:test";
import { ConnectorStore } from "../src/connector-store.js";
import { Memory } from "../src/memory.js";
import { COLUMNS, TABS, type Row } from "../src/store.js";

const prefix = "PCK Memory — ";
const project = {
  id: "file_1",
  name: "Atlas",
  url: "https://docs.google.com/spreadsheets/d/file_1/edit",
};
const file = { ...project, name: prefix + project.name };
const listing = { files: [file], complete: true };
const row: Row = {
  id: "d1",
  created_at: "2026-12-12T10:00:00Z",
  scope: "project",
  kind: "decision",
  status: "accepted",
  text: "=1+2",
  source: "Meeting",
  supersedes: "",
  next_action: "",
  open_questions: "",
};
const cells = COLUMNS.map((key) => row[key]);
const receipt = { ok: true };
function snapshot() {
  return {
    sheets: Object.values(TABS).map((title, i) => ({
      title,
      id: i + 41,
      values: [[...COLUMNS] as string[]],
    })),
    complete: true,
  };
}

function mock(replies: unknown[], folderId?: string) {
  const calls: { method: string; args: Record<string, any> }[] = [];
  const store = new ConnectorStore(async (method, args) => {
    calls.push({ method, args });
    return replies.shift();
  }, folderId);
  return { store, calls };
}

test("connector discovery scopes search, filters by exact prefix, and rejects partial or duplicate results", async () => {
  const { store, calls } = mock(
    [
      { ...listing, files: [file, { ...file, id: "elsewhere", name: "Copy of " + file.name }] },
      { ...listing, complete: false },
      { ...listing, files: [file, file] },
      { ...listing, nextPageToken: "more" },
    ],
    "folder",
  );
  assert.deepEqual(await store.listProjects(), [project]);
  assert.deepEqual(calls[0], { method: "search", args: { prefix, folderId: "folder" } });
  await assert.rejects(store.read({ ...project, id: "elsewhere" }), /discovery/);
  await assert.rejects(store.createProject("Delta", "other"), /folder/);
  await assert.rejects(store.listProjects(), /Incomplete/);
  await assert.rejects(store.read(project), /discovery/);
  await assert.rejects(store.listProjects(), /Duplicate/);
  await assert.rejects(store.listProjects(), /Incomplete/);
  assert.equal(calls.length, 4);
});

test("connector creation requires a fresh blank sheet and verifies the initialized tabs", async () => {
  const metadata = { blank: true, sheets: [{ title: "Feuille 1", id: 37 }] };
  const { store, calls } = mock([file, metadata, receipt, snapshot()], "folder");
  assert.deepEqual(await store.createProject("Atlas"), project);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["create", "metadata", "batch", "read"],
  );
  assert.deepEqual(calls[0].args, { folderId: "folder", name: prefix + "Atlas" });
  assert.deepEqual(calls[1].args, { id: project.id });
  assert.equal(calls[2].args.id, project.id);
  assert.equal(calls[2].args.requests[0].updateSheetProperties.properties.sheetId, 37);
  assert.deepEqual(calls[3].args, { id: project.id, tabs: Object.values(TABS) });
  const used = mock([file, { ...metadata, blank: false }]);
  await assert.rejects(used.store.createProject("Atlas"), /unconfirmed/i);
  assert.equal(used.calls.length, 2);
  const dirty = snapshot();
  dirty.sheets[0].values.push(cells);
  const conflict = mock([file, metadata, receipt, dirty]);
  await assert.rejects(conflict.store.createProject("Atlas"), /unconfirmed/i);
  await assert.rejects(conflict.store.append(project, row), /discovery/);
});

test("connector reads whole snapshots by tab title and invalidates append permissions on failed reads", async () => {
  const ok = snapshot();
  ok.sheets[0].values.push(cells.slice(0, 6));
  ok.sheets.reverse();
  const extra = snapshot(),
    missing = snapshot(),
    duplicate = snapshot(),
    empty = snapshot();
  extra.sheets[2].values[0].push("unexpected");
  missing.sheets.pop();
  duplicate.sheets[0].id = duplicate.sheets[1].id;
  empty.sheets[0].values.push([]);
  const badType = {
    ...ok,
    sheets: [{ ...ok.sheets[0], values: [COLUMNS, [42]] }, ...ok.sheets.slice(1)],
  };
  const invalid = [extra, missing, duplicate, empty, badType, { ...ok, complete: false }];
  const { store, calls } = mock([listing, ok, ...invalid]);
  await store.listProjects();
  assert.deepEqual(await store.read(project), [row]);
  for (const _ of invalid) {
    await assert.rejects(store.read(project));
    await assert.rejects(store.append(project, row), /Read/);
  }
  assert.equal(calls.length, invalid.length + 2);
});

test("connector appends a literal string to the numeric tab ID and requires a fresh read on retry", async () => {
  const data = snapshot();
  data.sheets[0].id = 0;
  data.sheets.reverse();
  const { store, calls } = mock([listing, data, { ok: false }]);
  await store.listProjects();
  await assert.rejects(store.append(project, row), /Read/);
  await store.read(project);
  await assert.rejects(store.append(project, row), /invalid/);
  await assert.rejects(store.append(project, row), /Read/);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].method, "batch");
  assert.equal(calls[2].args.id, project.id);
  const [op] = calls[2].args.requests;
  assert.deepEqual(Object.keys(op), ["appendCells"]);
  assert.equal(op.appendCells.sheetId, 0);
  assert.deepEqual(
    op.appendCells.rows[0].values.map((v: any) => v.userEnteredValue),
    cells.map((stringValue) => ({ stringValue })),
  );
});

test("connector round trip gives the memory engine a fresh snapshot after writing", async () => {
  const data = snapshot();
  const { store, calls } = mock([listing, data, receipt, data]);
  const memory = new Memory(store);
  await assert.rejects(
    memory.run("remember", {
      project: "Atlas",
      kind: "decision",
      status: "accepted",
      text: "Approve A",
      source: "Meeting",
    }),
    /Readback mismatch/,
  );
  assert.deepEqual(
    calls.map((c) => c.method),
    ["search", "read", "batch", "read"],
  );
});
