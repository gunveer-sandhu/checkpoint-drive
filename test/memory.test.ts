import assert from "node:assert/strict";
import test from "node:test";
import { DemoStore, demoStore } from "../src/demo.js";
import { Memory } from "../src/memory.js";
import { type Project, type Row } from "../src/store.js";
import { inspect } from "../src/history.js";

const project = "Atlas";
const decision = {
  project,
  kind: "decision",
  source: "Fictional design review",
  status: "accepted",
  text: "Use transit data.",
  request_id: "D-10",
};
const change = {
  project,
  id: "D-10",
  text: "Use bike data.",
  source: "Second design review",
  status: "accepted",
  request_id: "D-11",
};

test("fresh session gets current decisions and handoff, without promoting suggestions or asking again", async () => {
  const store = await demoStore();
  const one = new Memory(store);
  await one.run("remember", decision);
  await one.run("supersede", change);
  await one.run("checkpoint", {
    project,
    summary: "Design review finished.",
    next_action: "Draft the route map.",
  });
  const two = new Memory(store);
  const data = await two.run("resume_project", { project: "  PROJECT    ATLAS  " });
  assert.ok("apply" in data);
  assert.equal(data.checkpoint?.next_action, "Draft the route map.");
  assert.ok(data.apply.some((r) => r.id === change.request_id));
  assert.ok(data.apply.every((r) => ["accepted", "active"].includes(r.status)));
  assert.ok(data.pending.some((r) => r.id === "D-3"));
  assert.doesNotMatch(JSON.stringify(data), /transit data|SQLite/);
  const historical = await two.run("recall", { project, id: "D-10", include_history: true });
  assert.ok("records" in historical);
  assert.equal(historical.records[0].current, false);
  assert.deepEqual(historical.records[0].replaced_by, ["D-11"]);
});

test("a duplicate project name requires its exact id, never a fuzzy name or an arbitrary match", async () => {
  const store = await demoStore();
  const duplicate = await store.createProject("PROJECT  atlas");
  const m = new Memory(store);
  await assert.rejects(m.run("resume_project", { project: "atla" }), /not found/);
  await assert.rejects(m.run("remember", decision), /Ambiguous/);
  await assert.rejects(m.run("create_project", { name: "ATLAS" }), /already exists/);
  const empty = await m.run("resume_project", { project: "id:" + duplicate.id });
  assert.ok("total" in empty);
  assert.equal(empty.total, 0);
  await assert.rejects(
    m.run("supersede", { ...change, project: "id:" + duplicate.id, id: "D-2" }),
    /target missing/,
  );
});

test("same request id replays only identical writes, including replacements", async () => {
  const store = await demoStore();
  const m = new Memory(store);
  const initial = (await store.read((await store.listProjects())[0])).length;
  const writes = await Promise.all([m.run("remember", decision), m.run("remember", decision)]);
  assert.deepEqual(
    writes.map((r) => "replayed" in r && r.replayed),
    [false, true],
  );
  await assert.rejects(m.run("remember", { ...decision, text: "different" }), /different content/);
  await m.run("supersede", change);
  const again = await m.run("supersede", change);
  assert.ok("replayed" in again && again.replayed);
  assert.equal((await store.read((await store.listProjects())[0])).length, initial + 2);
});

test("a proposal cannot silently displace a decision and unsupported fields fail closed", async () => {
  const m = new Memory(await demoStore());
  await assert.rejects(
    m.run("supersede", { ...change, id: "D-2", status: "proposed" }),
    /cannot replace/,
  );
  await assert.rejects(m.run("remember", { ...decision, status: "done" }), /Invalid status/);
  await assert.rejects(m.run("remember", { ...decision, source: "   " }));
  await assert.rejects(m.run("remember", { ...decision, supersedes: "D-2" }));
  await assert.rejects(m.run("remember", { ...decision, status: "retired" }));
  await assert.rejects(m.run("checkpoint", { project, summary: "ok", next_action: " " }));
  await assert.rejects(m.run("supersede", { ...change, id: "S-1" }));
  await m.run("supersede", { ...change, id: "D-3" });
  const scoped = await m.run("resume_project", { project, scope: "Reports" });
  assert.ok("apply" in scoped && scoped.apply.some((r) => r.scope === "reports" && r.id === "D-11"));
});

test("scope includes global rules and excludes unrelated work. Pagination never loses an applicable rule", async () => {
  const m = new Memory(await demoStore());
  await m.run("remember", { ...decision, scope: "billing" });
  await m.run("remember", { ...decision, request_id: "D-20", text: "Bill in Euros.", scope: "billing" });
  const ids = [];
  let offset: number | null = 0;
  do {
    const data = await m.run("resume_project", {
      project,
      scope: "BILLING",
      task: "Euros",
      limit: 1,
      offset,
    });
    assert.ok("apply" in data);
    ids.push(...data.apply.map((r) => r.id));
    assert.equal(data.pending.length, 0);
    assert.equal(data.open_tasks.length, 0);
    offset = data.next_offset;
  } while (offset !== null);
  assert.equal(ids[0], "D-20");
  assert.deepEqual(new Set(ids), new Set(["C-1", "D-2", "D-10", "D-20"]));
  const found = await m.run("recall", { project, query: "EUROS billing", kind: "decision" });
  assert.ok("records" in found && found.records.length === 1);
});

test("record count and page size are independent. Long notes stay whole", async () => {
  const m = new Memory(await demoStore());
  for (let i = 0; i < 12; i++)
    await m.run("remember", { ...decision, request_id: "long-" + i, text: "x".repeat(2000) });
  const page = await m.run("recall", { project, query: "long-", limit: 50 });
  assert.ok("records" in page);
  assert.ok(page.next_offset && page.next_offset < 12);
  assert.equal(page.total, 12);
  assert.ok(page.records.every((r) => r.text.length === 2000));
});

test("an interrupted write can be found from a fresh session and safely replayed by id", async () => {
  class Interrupt extends DemoStore {
    async append(p: Project, r: Row) {
      await super.append(p, r);
      throw new Error("No receipt.");
    }
  }
  const store = new Interrupt();
  const m = new Memory(store);
  await m.run("create_project", { name: project });
  await assert.rejects(m.run("remember", decision), /outcome unknown.*D-10/);
  const result = await new Memory(store).run("remember", decision);
  assert.ok("replayed" in result && result.replayed);
  assert.equal((await store.read((await store.listProjects())[0])).length, 1);
});

test("a success receipt without persisted data does not count as success", async () => {
  const store = new DemoStore();
  store.append = async () => {};
  const m = new Memory(store);
  await m.run("create_project", { name: project });
  await assert.rejects(m.run("remember", decision), /Readback mismatch.*outcome unknown/);
});

test("two live replacements are withheld until a branch is retired", async () => {
  const store = await demoStore();
  const m = new Memory(store);
  await m.run("remember", decision);
  await m.run("supersede", change);
  const p = (await store.listProjects())[0];
  const saved = (await store.read(p)).find((r) => r.id === "D-11")!;
  await store.append(p, { ...saved, id: "D-12", text: "Alternative from another writer." });
  const data = await m.run("resume_project", { project });
  assert.ok("conflicts" in data && data.conflicts.length === 1);
  assert.deepEqual(new Set(data.conflicts[0]), new Set(["D-11", "D-12"]));
  assert.ok(!data.apply.some((r) => ["D-11", "D-12"].includes(String(r.id))));
  await m.run("supersede", {
    ...change,
    request_id: "D-13",
    id: "D-12",
    status: "retired",
    text: "Withdrawn after review.",
  });
  const resolved = await m.run("resume_project", { project });
  assert.ok("conflicts" in resolved && !resolved.conflicts.length);
  assert.ok(resolved.apply.some((r) => r.id === "D-11"));
});

test("damaged links, cycles and ID collisions fail explicitly", async () => {
  const store = await demoStore();
  const [r] = await store.read((await store.listProjects())[0]);
  assert.throws(() => inspect([{ ...r, supersedes: "absent" }]), /Invalid replacement/);
  assert.throws(() => inspect([{ ...r, supersedes: r.id }]), /cycle/);
  assert.throws(() => inspect([r, { ...r, text: "changed" }]), /share ID/);
  assert.throws(() => inspect([r, { ...r, id: "D-99", scope: "other", supersedes: r.id }]), /scope/);
});

test("latest checkpoint in a requested work area takes precedence. Earlier handoffs remain searchable", async () => {
  const m = new Memory(await demoStore());
  for (const [i, scope] of ["reports", "reports", "billing"].entries()) {
    await m.run("checkpoint", {
      project,
      scope,
      summary: "Handoff " + i,
      next_action: "Continue " + scope,
    });
  }
  const scoped = await m.run("resume_project", { project, scope: "reports" });
  assert.ok("checkpoint" in scoped && scoped.checkpoint?.text === "Handoff 1");
  const general = await m.run("resume_project", { project });
  assert.ok("checkpoint" in general && general.checkpoint?.text === "Handoff 2");
  const all = await m.run("recall", { project, kind: "session", include_history: true });
  assert.ok("records" in all && all.records.length === 4);
  assert.ok(all.records.some((r) => !r.current && r.text === "Handoff 0"));
});

test("closed tasks leave the briefing, while source references and tentative facts retain their roles", async () => {
  const m = new Memory(await demoStore());
  await m.run("supersede", { ...change, id: "T-1", status: "done", text: "Draft complete." });
  await m.run("remember", {
    ...decision,
    kind: "fact",
    text: "Unverified supplier",
    status: "unverified",
  });
  await m.run("remember", {
    ...decision,
    kind: "source",
    request_id: "src",
    text: "Policy document",
    status: "active",
  });
  const data = await m.run("resume_project", { project });
  assert.ok("open_tasks" in data && data.open_tasks.length === 0);
  assert.ok(data.pending.some((r) => r.kind === "fact"));
  assert.ok(data.context.some((r) => r.kind === "source"));
  assert.ok(!data.apply.some((r) => r.kind === "fact" || r.kind === "source"));
});
