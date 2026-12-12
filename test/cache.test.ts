import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";

const url = new URL("../skills/checkpoint-drive/scripts/cache.mjs", import.meta.url);
const { openCache } = await import(url.href);
const state = {
  version: "9234567890123456789",
  tables: { Decisions: [["D1", "Use fictional data"]] },
  pending: [],
};
const dirty = {
  ...state,
  version: null,
  pending: [
    { tab: "Decisions", cells: ["D2", "Updated rule"], base: ["D1", "Use fictional data"] },
  ],
};
const size = Buffer.byteLength(JSON.stringify(state));
function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "checkpoint-drive-cache-"));
  const options = {
    directory,
    account: "fictional-user",
    fileId: "fictional-file",
    maxBytes: 2 * size,
  };
  const handles = new Set<{ close(): void }>();
  t.after(() => {
    for (const h of handles) h.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    options,
    open(fileId = options.fileId, account = options.account, maxBytes = options.maxBytes) {
      const c = openCache({ ...options, fileId, account, maxBytes });
      handles.add(c);
      return c;
    },
  };
}

test("cache is durable, scoped to account and file, and never stores connector options", (t) => {
  const { options, open } = fixture(t);
  const first = open();
  assert.equal(first.read(), undefined);
  assert.equal(first.status(), undefined);
  first.write(state);
  assert.throws(() => first.write({ ...state, token: "do not store" }), /Expected/);
  assert.deepEqual(first.read(), state);
  first.close();
  const again = open();
  assert.deepEqual(again.status(), { version: state.version, pending: 0 });
  assert.deepEqual(again.read(), state);
  assert.equal(open("different-file").read(), undefined);
  assert.equal(open(undefined, "different-user").status(), undefined);
  for (const f of readdirSync(options.directory)) {
    assert(!f.includes("fictional"));
    if (process.platform !== "win32")
      assert.equal(statSync(join(options.directory, f)).mode & 0o077, 0);
  }
});

test("one lease per project blocks concurrent writers across processes and recovers at exit", (t) => {
  const { options, open } = fixture(t);
  const first = open();
  first.write(state);
  assert.throws(() => open(), /busy/);
  const child = () =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import {openCache} from ${JSON.stringify(url.href)};
    const db=openCache(${JSON.stringify(options)});
    db.write(${JSON.stringify(dirty)});
    process.exit(0);`,
      ],
      { encoding: "utf8", timeout: 8000 },
    );
  const blocked = child();
  assert.match(blocked.stderr, /cache is busy/);
  assert.deepEqual(first.read(), state);
  first.close();
  const done = child();
  assert.equal(done.status, 0, done.stderr);
  const after = open();
  assert.deepEqual(after.status(), { version: null, pending: 1 });
  assert.deepEqual(after.read(), dirty);
});

test("least recently read clean project is evicted, offline work is pinned even over budget", (t) => {
  const { open } = fixture(t);
  const pending = open("pending", undefined, 1);
  pending.write(dirty);
  assert.throws(() => pending.write(state), /budget/);
  pending.close();
  for (const key of ["first", "second"]) {
    const c = open(key);
    c.write(state);
    c.close();
  }
  const hit = open("first");
  assert.deepEqual(hit.read(), state);
  hit.close();
  const third = open("third");
  assert.equal(third.write(state).evicted, 1);
  assert.equal(open("second").status(), undefined);
  assert.deepEqual(open("first").read(), state);
  assert.deepEqual(open("pending").read(), dirty);
});

test("cache pressure rolls back clean evictions when an active lease blocks the write", (t) => {
  const { open } = fixture(t);
  const a = open("a");
  a.write(state);
  a.close();
  const b = open("b");
  b.write(state);
  const c = open("c", undefined, size);
  assert.throws(() => c.write(state), /active projects/);
  assert.deepEqual(open("a").read(), state);
  assert.deepEqual(b.read(), state);
  assert.equal(c.read(), undefined);
});

test("metadata-only status avoids decoding payloads and identity mismatch stops replay", (t) => {
  const { open, options } = fixture(t);
  const a = open("a");
  a.write(dirty);
  a.close();
  const b = open("b");
  b.write(dirty);
  b.close();
  const database = readdirSync(options.directory).find((f) => f.endsWith(".sqlite"))!;
  const db = new DatabaseSync(join(options.directory, database));
  try {
    db.exec(
      "UPDATE snapshots SET body=(SELECT body FROM snapshots AS src WHERE src.id<>snapshots.id)",
    );
  } finally {
    db.close();
  }
  const reads = [open("a"), open("b")];
  for (const h of reads) assert.deepEqual(h.status(), { version: null, pending: 1 });
  assert.throws(() => reads.map((h) => h.read()), /Mismatched project cache/);
});

test("corrupt pending payload fails closed without exposing its text or dropping the queue", (t) => {
  const { open, options } = fixture(t);
  const a = open();
  a.write(dirty);
  a.close();
  const database = readdirSync(options.directory).find((f) => f.endsWith(".sqlite"))!;
  const db = new DatabaseSync(join(options.directory, database));
  try {
    db.exec("UPDATE snapshots SET body=zeroblob(length(body))");
  } finally {
    db.close();
  }
  const b = open();
  assert.throws(() => b.read(), /Unreadable project cache/);
  assert.deepEqual(b.status(), { version: null, pending: 1 });
});
