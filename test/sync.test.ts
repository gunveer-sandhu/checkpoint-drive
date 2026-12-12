import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { heron } from "./hybrid-fixture.js";

const helper = new URL("../skills/checkpoint-drive/scripts/", import.meta.url);
const { projectSync, localStep } = await import(new URL("sync.mjs", helper).href);
const change = (id: string, parent = "", text = "Admit visitors by reservation.") => [
  id,
  "2026-12-01T12:00:00Z",
  "project",
  "accepted",
  text,
  "Test",
  parent,
  "",
  "",
];
function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "pck-sync-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = { directory, account: "agent-a", fileId: "fictional-file", readOnly: false };
  const data = heron();
  const calls = { version: 0, read: 0, append: 0 };
  let version = 9007199254740993n;
  const remote = {
    async version() {
      calls.version++;
      return String(version);
    },
    async read() {
      calls.read++;
      return structuredClone(data);
    },
    async append(tab: string, cells: string[]) {
      calls.append++;
      data[tab].push(cells.slice());
      version++;
    },
  };
  const start = () => projectSync(config, remote);
  return {
    config,
    data,
    remote,
    calls,
    start,
    update() {
      version++;
    },
  };
}

test("a stable file version skips contents, and a direct edit invalidates the cache", async (t) => {
  const f = setup(t),
    s = f.start();
  await s.sync();
  assert.equal(
    (await s.resume({ hybrid: true, task: "foyer", scope: "events" })).sync.cacheHit,
    true,
  );
  assert.equal(f.calls.read, 1);
  f.data.Decisions[2][4] = "Edited on a phone.";
  f.update();
  const refreshed = await s.recall({ id: "D2" });
  assert.equal(refreshed.records[0].text, "Edited on a phone.");
  assert.equal(refreshed.sync.cacheHit, false);
  assert.equal(f.calls.read, 2);
  assert.equal((await f.start().resume()).sync.cacheHit, true);
  assert.equal(f.calls.read, 2);
});
test("agent saves locally first and only marks synced after readback", async (t) => {
  const f = setup(t),
    s = f.start();
  await s.sync();
  f.remote.append = async () => {
    throw Error("Offline during append");
  };
  await assert.rejects(s.save("Decisions", change("D30", "D2")), /Offline/);
  assert.equal((await s.status()).pending, 1);
  const local = await s.recall({ id: "D30" }, { offline: true });
  assert.equal(local.sync.status, "pending");
  assert.equal(local.records[0].id, "D30");
  assert.equal(f.data.Decisions.length, 13);
  f.remote.append = async () => {};
  await assert.rejects(s.sync(), /Unverified/);
  assert.equal((await s.status()).pending, 1);
});
test("a lost response after append cannot duplicate the row, even across restarts", async (t) => {
  const f = setup(t),
    s = f.start();
  await s.sync();
  const append = f.remote.append;
  f.remote.append = async (tab, cells) => {
    await append(tab, cells);
    throw Error("Timeout");
  };
  await assert.rejects(s.save("Decisions", change("D30", "D2")), /Timeout/);
  assert.equal((await s.status()).pending, 1);
  const result = await f.start().onReconnect();
  assert.equal(result.status, "synced");
  assert.equal(f.calls.append, 1);
  assert.equal((await s.status()).pending, 0);
});
test("conflicting direct edits remain recoverable and are never overwritten", async (t) => {
  const f = setup(t),
    s = f.start();
  await s.sync();
  await s.save("Decisions", change("D30", "D2"), { offline: true });
  f.data.Decisions[2][4] = "A different policy set in Drive.";
  f.update();
  const sync = await s.onReconnect();
  assert.equal(sync.status, "conflict");
  assert.equal(sync.pending, 1);
  const report = await s.readiness();
  assert.equal(report.sync, "conflict");
  assert.equal(report.pending, 1);
  assert.equal(report.conflict, undefined);
  assert.equal(f.calls.append, 0);
  assert.equal(
    (await s.recall({ id: "D2" }, { offline: true })).records[0].text,
    f.data.Decisions[2][4],
  );
  const review = await localStep(f.config, "pending");
  assert.equal(review.changes[0].cells[0], "D30");
  assert.ok(review.changes[0].base[4].includes("synthetic"));
  await assert.rejects(
    localStep(f.config, "discard", { fingerprint: "wrong", confirmDiscard: true }),
    /exact conflict/,
  );
  assert.equal(
    (
      await localStep(f.config, "discard", {
        fingerprint: sync.conflict.fingerprint,
        confirmDiscard: true,
      })
    ).pending,
    0,
  );
});
test("concurrent successor and ID collision both stay pending", async (t) => {
  for (const replacement of [change("D31", "D2"), change("D30", "", "Different.")]) {
    const f = setup(t),
      s = f.start();
    await s.sync();
    await s.save("Decisions", change("D30", "D2"), { offline: true });
    await f.remote.append("Decisions", replacement);
    assert.equal((await s.sync()).status, "conflict");
    assert.equal(f.calls.append, 1);
  }
});
test("dependent offline edits replay in order alongside unrelated Drive edits", async (t) => {
  const f = setup(t),
    s = f.start();
  await s.sync();
  const opts = { offline: true };
  await s.save("Decisions", change("D30", "D2"), opts);
  await s.save("Decisions", change("D31", "D30", "Newer policy."), opts);
  await s.save("Entities", ["E3", "Entry counter", "turnstile", "project"], opts);
  await s.save("Relationships", ["E3", "governed_by", "D31"], opts);
  assert.equal(f.calls.read, 1);
  await f.remote.append("Decisions", change("D32"));
  const end = f.start();
  assert.equal((await end.onReconnect()).pending, 0);
  const page = await end.resume({ hybrid: true, task: "turnstile" });
  assert.equal(page.apply[0].id, "D31");
  assert.ok(page.apply.some((r: { id: string }) => r.id === "D32"));
  assert.equal(f.calls.append, 5);
});
test("read-only and offline modes never transmit queued edits, and unbound caches fail closed", async (t) => {
  const f = setup(t);
  await assert.rejects(f.start().resume({}, { offline: true }), /Load/);
  await f.start().sync();
  await f.start().save("Decisions", change("D33"), { offline: true });
  const viewer = projectSync({ ...f.config, readOnly: true }, f.remote);
  assert.equal((await viewer.sync()).pending, 1);
  await assert.rejects(viewer.save("Decisions", change("D34")), /read-only/);
  await assert.rejects(f.start().save("Embeddings", ["D34"]), /memory and graph/);
  const wrong = projectSync({ ...f.config, account: "other" }, f.remote);
  await assert.rejects(wrong.resume({}, { offline: true }), /Load/);
  f.remote.version = async () => {
    throw Error("Access lost");
  };
  await assert.rejects(viewer.resume(), /Access lost/);
  assert.equal(f.calls.append, 0);
});
test("no stale read or write after a change between version checks", async (t) => {
  const f = setup(t),
    s = f.start();
  await s.sync();
  await s.save("Decisions", change("D30"), { offline: true });
  const read = f.remote.read;
  f.remote.read = async () => {
    const subset = await read();
    f.update();
    return subset;
  };
  await assert.rejects(s.onReconnect(), /changed during/);
  assert.equal((await s.status()).pending, 1);
  assert.equal(f.calls.append, 0);
});
test("standalone skill CLI queues and verifies a connector handoff across processes", (t) => {
  const f = setup(t);
  const cli = fileURLToPath(new URL("sync-cli.mjs", helper));
  const env = {
    ...process.env,
    CHECKPOINT_CACHE_DIR: f.config.directory,
    CHECKPOINT_ACCOUNT: f.config.account,
    CHECKPOINT_FILE_ID: f.config.fileId,
  };
  const run = (name: string, payload: unknown) => {
    const proc = spawnSync(process.execPath, [cli, name, "--writer"], {
      env,
      input: JSON.stringify(payload),
      encoding: "utf8",
    });
    assert.equal(proc.status, 0, proc.stderr);
    return JSON.parse(proc.stdout);
  };
  const snapshot = {
    account: f.config.account,
    fileId: f.config.fileId,
    version: null,
    versionBefore: null,
    tables: f.data,
    complete: true,
  };
  assert.equal(run("readiness", {}).cache, "empty");
  assert.equal(run("observe", snapshot).pending, 0);
  assert.equal(run("stage", { tab: "Decisions", cells: change("D30", "D2") }).pending, 1);
  const info = run("readiness", {});
  assert.equal(info.cache, "available");
  assert.equal(info.sync, "pending");
  assert.equal(info.pending, 1);
  assert.equal(info.next, undefined);
  assert.equal(info.offline, null);
  const next = run("observe", snapshot).next;
  assert.equal(next.cells[0], "D30");
  f.data.Decisions.push(next.cells);
  assert.equal(run("observe", snapshot).pending, 0);
  assert.equal(run("recall", { id: "D30" }).records[0].text, change("D30")[4]);
});

test("local work cannot pretend to have refreshed or saved to Drive", async (t) => {
  const f = setup(t),
    s = f.start();
  await s.sync();
  assert.equal((await s.resume({}, { offline: true })).sync.status, "cached");
  const original = await localStep(f.config, "pending");
  assert.equal(original.status, "cached");
  await assert.rejects(
    localStep(f.config, "observe", {
      fileId: "different",
      account: f.config.account,
      complete: true,
      versionBefore: null,
      version: null,
      tables: f.data,
    }),
    /misbound/,
  );
  await assert.rejects(
    localStep(f.config, "observe", {
      fileId: f.config.fileId,
      account: f.config.account,
      complete: true,
      versionBefore: "2",
      version: "3",
      tables: f.data,
    }),
    /changed/,
  );
  await assert.rejects(
    s.save("Decisions", change("D2", "", "Collision"), { offline: true }),
    /different content/,
  );
  await assert.rejects(
    s.save("Decisions", change("D33", "D1"), { offline: true }),
    /no longer current/,
  );
  const online = await s.save("Decisions", change("D30", "D2"));
  assert.equal(online.status, "synced");
  assert.equal(online.pending, 0);
  assert.equal(f.calls.append, 1);
  assert.equal(f.data.Decisions.at(-1)?.[0], "D30");
});

test("a new remote checkpoint conflicts with an offline handoff in the same scope", async (t) => {
  const f = setup(t),
    s = f.start();
  await s.sync();
  const session = (id: string) => [
    id,
    "2026-12-01T11:30:00Z",
    "project",
    "checkpoint",
    "Draft ready.",
    "Trial",
    "",
    "Check orientation.",
    "",
  ];
  await s.save("Sessions", session("S20"), { offline: true });
  await f.remote.append("Sessions", session("S21"));
  const result = await s.onReconnect();
  assert.equal(result.status, "conflict");
  assert.equal(f.data.Sessions.at(-1)?.[0], "S21");
  assert.equal(result.pending, 1);
});
