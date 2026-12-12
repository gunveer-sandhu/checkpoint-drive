import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { heron } from "./hybrid-fixture.js";

const scripts = new URL("../skills/checkpoint-drive/scripts/", import.meta.url);
const { openCache } = await import(new URL("cache.mjs", scripts).href);
const { projectSync, localStep } = await import(new URL("sync.mjs", scripts).href);
const marker = { version: null, pending: 0, cacheUnavailable: true };
const decision = (id: string) => [
  id,
  "2026-12-02T10:00:00Z",
  "project",
  "accepted",
  "Use the north gate.",
  "Trial",
];
const clean = { version: "2", tables: { Decisions: [decision("D31")] }, pending: [] };
const dirty = {
  version: "1",
  tables: { Decisions: [] },
  pending: [{ tab: "Decisions", cells: decision("D31") }],
};

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "pck-capacity-"));
  const config = { directory, account: "test-account", fileId: "test-sheet", readOnly: false };
  const handles = new Set<{ close(): void }>();
  t.after(() => {
    for (const db of handles) db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  function open(maxBytes = 1, fileId = config.fileId, account = config.account) {
    const db = openCache({ ...config, maxBytes, fileId, account });
    handles.add(db);
    return db;
  }
  return { config, open };
}

test("a receipt survives reopening, stays scoped and never exposes the stale snapshot", (t) => {
  const { open } = fixture(t);
  const first = open();
  assert.throws(() => first.recordVerified(clean), /budget/);
  first.write(dirty);
  assert.throws(() => first.write(clean), /budget/);
  assert.throws(() => first.recordVerified(dirty), /unverified/);
  assert.deepEqual(first.read(), dirty);
  assert.deepEqual(first.recordVerified(clean), { cached: false });
  assert.deepEqual(first.status(), marker);
  assert.equal(first.read(), undefined);
  first.close();
  const next = open();
  assert.deepEqual(next.recordVerified(clean), { cached: false });
  assert.deepEqual(next.status(), marker);
  assert.equal(next.read(), undefined);
  assert.equal(open(1, "other-file").status(), undefined);
  assert.equal(open(1, undefined, "other-user").status(), undefined);
  next.close();
  const restored = open(10000);
  assert.deepEqual(restored.recordVerified(clean), { cached: true });
  assert.deepEqual(restored.status(), { version: "2", pending: 0 });
  assert.deepEqual(restored.read(), clean);
});

test("active projects can block storage without reviving a verified outbox", (t) => {
  const { open } = fixture(t);
  const limit = Buffer.byteLength(JSON.stringify(clean));
  const active = open(limit, "active");
  active.write(clean);
  const queued = open(1, "queued");
  queued.write(dirty);
  const writer = open(limit);
  writer.write(dirty);
  assert.deepEqual(writer.recordVerified(clean), { cached: false });
  assert.deepEqual(active.read(), clean);
  assert.deepEqual(queued.read(), dirty);
  assert.deepEqual(writer.status(), marker);
  active.close();
  assert.deepEqual(writer.recordVerified(clean), { cached: true });
  assert.deepEqual(writer.read(), clean);
  assert.deepEqual(queued.read(), dirty);
});

test("failed receipt transaction leaves the entire outbox retryable", (t) => {
  const { config, open } = fixture(t);
  const initial = open();
  initial.write(dirty);
  initial.close();
  const name = readdirSync(config.directory).find((file) => file.endsWith(".sqlite"))!;
  const sqlite = new DatabaseSync(join(config.directory, name));
  try {
    sqlite.exec(`
      CREATE TRIGGER reject_receipt BEFORE INSERT ON uncached_receipts
      BEGIN SELECT RAISE(ABORT, 'storage unavailable'); END;
    `);
  } finally {
    sqlite.close();
  }
  const db = open();
  assert.throws(() => db.recordVerified(clean), /storage unavailable/);
  assert.deepEqual(db.read(), dirty);
});

function simulatedDrive(versioned: boolean) {
  const tables = heron();
  let writes = 0;
  const remote = {
    async version() {
      return versioned ? String(1 + writes) : null;
    },
    async read() {
      return structuredClone(tables);
    },
    async append(tab: string, cells: string[]) {
      tables[tab].push(cells.slice());
      writes++;
    },
  };
  return { remote, tables, count: () => writes };
}

for (const versioned of [true, false]) {
  test(`over-budget verified save survives restart (versioned=${versioned})`, async (t) => {
    const { config, open } = fixture(t);
    const { remote, count } = simulatedDrive(versioned);
    await projectSync(config, remote).sync();
    // Only the newly appended row takes the snapshot past this limit.
    const db = open();
    const small = { ...config, maxBytes: Buffer.byteLength(JSON.stringify(db.read())) };
    db.close();
    const result = await projectSync(small, remote).save("Decisions", decision("D31"));
    assert.equal(result.status, "synced");
    assert.equal(result.pending, 0);
    assert.equal(result.cacheUnavailable, true);
    const restart = projectSync(small, remote);
    assert.deepEqual(await restart.status(), { ...marker, status: "synced" });
    await assert.rejects(restart.resume({}, { offline: true }));
    await assert.rejects(restart.save("Decisions", decision("D32"), { offline: true }));
    assert.equal((await restart.sync()).cacheUnavailable, true);
    const recovered = projectSync(config, remote);
    assert.equal((await recovered.sync()).pending, 0);
    const result2 = await recovered.recall({ id: "D31" }, { offline: true });
    assert.equal(result2.records[0].text, decision("D31")[4]);
    assert.equal(count(), 1);
  });
}

test("a lost final reply clears only after a new readback matches the last queued row", async (t) => {
  const { config } = fixture(t);
  const { remote, count } = simulatedDrive(false);
  const writer = projectSync(config, remote);
  await writer.sync();
  for (const id of ["D31", "D32"]) await writer.save("Decisions", decision(id), { offline: true });
  const small = { ...config, maxBytes: 1 };
  const append = remote.append;
  remote.append = async (tab, cells) => {
    await append(tab, cells);
    if (cells[0] === "D32") throw new Error("Timeout");
  };
  await assert.rejects(projectSync(small, remote).sync(), /Timeout/);
  assert.equal((await writer.status()).pending, 1);
  const result = await projectSync(small, remote).onReconnect();
  assert.equal(result.pending, 0);
  assert.equal(result.cacheUnavailable, true);
  assert.equal(count(), 2);
});

test("manual connector observation requires a matching literal row before clearing the queue", async (t) => {
  const { config } = fixture(t);
  const { tables } = simulatedDrive(false);
  const payload = { ...config, version: null, versionBefore: null, tables, complete: true };
  await localStep(config, "observe", payload);
  const small = { ...config, maxBytes: 1 };
  const cells = decision("D31");
  await localStep(small, "stage", { tab: "Decisions", cells });
  const changed = [...cells];
  changed[4] = "Use the south gate.";
  tables.Decisions.push(changed);
  assert.equal((await localStep(small, "observe", payload)).status, "conflict");
  assert.equal((await localStep(small, "status")).pending, 1);
  tables.Decisions.pop();
  tables.Decisions.push(cells);
  const receipt = await localStep(small, "observe", payload);
  assert.equal(receipt.status, "synced");
  assert.equal(receipt.next, undefined);
  assert.equal(receipt.cacheUnavailable, true);
  assert.deepEqual(await localStep(small, "status"), { ...marker, status: "synced" });
  await assert.rejects(localStep(small, "resume"));
  assert.equal((await localStep(small, "observe", payload)).cacheUnavailable, true);
  await localStep(config, "observe", payload);
  assert.equal((await localStep(config, "recall", { id: "D31" })).records[0].text, cells[4]);
});
