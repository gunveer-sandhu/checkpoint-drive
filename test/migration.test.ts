import assert from "node:assert/strict";
import test from "node:test";
import { DemoStore } from "../src/demo.js";
import { Memory } from "../src/memory.js";
import { planMigration, type MigrationCandidate } from "../src/migration.js";
import { COLUMNS, TABS, type Row } from "../src/store.js";

const day: MigrationCandidate = {
  doc_id: "fictional-review",
  locator: "Publication / Schedule / paragraph 2",
  key: "mail-day",
  kind: "decision",
  status: "accepted",
  text: "Publish on Tuesday.",
};
const idea: MigrationCandidate = {
  ...day,
  key: "audio",
  locator: "Ideas / item 3",
  status: "proposed",
  text: "Offer an audio edition.",
};
const update = { ...day, text: "Publish on Thursday.", supersedes: "doc.mail-day.1" };
const session: MigrationCandidate = {
  ...day,
  key: "handoff",
  locator: "Handoff",
  kind: "session",
  status: "checkpoint",
  text: "Sources reviewed.",
  next_action: "Draft a bulletin.",
  open_questions: "Audio edition?",
};
const proposed = [day, idea, session];

function tables(rows: Omit<Row, "created_at">[]) {
  const tabs: Record<string, string[][]> = {};
  for (const title of Object.values(TABS)) tabs[title] = [[...COLUMNS]];
  for (const row of rows) {
    const dated = { created_at: "2026-03-01T00:00:00Z", ...row };
    tabs[TABS[row.kind]].push(COLUMNS.map((column) => dated[column]));
  }
  return tabs;
}

// Simulate the approved step using the actual memory engine and a disposable store.
async function apply(memory: Memory, rows: Omit<Row, "created_at">[]) {
  for (const row of rows) {
    const { kind, status, text, scope, source, next_action, open_questions, supersedes } = row;
    const common = { project: "Spruce", request_id: row.id, source };
    if (kind === "session") {
      await memory.run("checkpoint", {
        ...common,
        scope,
        summary: text,
        next_action,
        open_questions,
      });
    } else {
      const record = { ...common, text, status, next_action: next_action || undefined };
      if (supersedes) await memory.run("supersede", { ...record, id: supersedes });
      else await memory.run("remember", { ...record, scope, kind });
    }
  }
}

test("a migration preview is pure and preserves exact source locations, statuses and stable IDs", () => {
  const copy = structuredClone(proposed);
  const plan = planMigration(null, proposed);
  assert.deepEqual(planMigration(tables([]), proposed), plan);
  assert.deepEqual(planMigration(null, [session, day, idea]), plan);
  assert.deepEqual(proposed, copy);
  assert.deepEqual(
    plan.append.map((r) => r.id),
    ["doc.mail-day.1", "doc.audio.1", "doc.handoff.1"],
  );
  assert.deepEqual(
    plan.append.map((r) => r.status),
    ["accepted", "proposed", "checkpoint"],
  );
  assert.equal(
    plan.append[0].source,
    "https://docs.google.com/document/d/fictional-review/edit — " + day.locator,
  );
  assert.ok(!("created_at" in plan.append[0]));
  assert.deepEqual(plan.conflicts, []);
  const duplicate = planMigration(null, [day, { ...day, key: "other", doc_id: "second-doc" }]);
  assert.equal(duplicate.append.length, 1);
  assert.equal(duplicate.skipped[0].id, "doc.mail-day.1");
  const same = planMigration(tables(plan.append), [{ ...day, supersedes: "doc.mail-day.1" }]);
  assert.deepEqual(same.append, []);
  assert.equal(same.skipped[0].reason, "duplicate");
});

test("approved import resumes after a partial write, preserves history and cannot revive a stale Doc", async () => {
  const store = new DemoStore();
  const project = await store.createProject("Spruce");
  const read = async () => tables(await store.read(project));
  const plan = planMigration(await read(), proposed);
  await apply(new Memory(store), plan.append.slice(0, 1));
  const remaining = planMigration(await read(), proposed);
  assert.deepEqual(remaining.append, plan.append.slice(1));
  await apply(new Memory(store), remaining.append);

  const changed = planMigration(await read(), [update]);
  assert.equal(changed.append[0].id, "doc.mail-day.2");
  await apply(new Memory(store), changed.append);
  const retry = planMigration(await read(), [update, idea, session]);
  assert.equal(retry.skipped.length, 3);
  assert.deepEqual(retry.append, []);
  assert.deepEqual(retry.conflicts, []);
  const stale = planMigration(await read(), proposed);
  assert.equal(stale.skipped[0].reason, "historical");
  assert.deepEqual(stale.append, []);

  const resume = await new Memory(store).run("resume_project", { project: project.name });
  assert.ok("apply" in resume);
  assert.deepEqual(
    resume.apply.map((r) => r.text),
    [update.text],
  );
  assert.deepEqual(
    resume.pending.map((r) => r.text),
    [idea.text],
  );
  assert.equal(resume.checkpoint?.next_action, session.next_action);
  assert.equal((await store.read(project)).length, 4);
});

test("a changed source needs an explicit current target, including after an outside edit", () => {
  const first = planMigration(null, [day]).append;
  const outside = { ...first[0], id: "D-2", supersedes: first[0].id, text: "Publish on Friday." };
  const tabs = tables([...first, outside]);
  const before = structuredClone(tabs);
  for (const bad of [
    { ...day, text: "Publish on Monday." },
    update,
    { ...update, supersedes: "missing" },
    { ...update, scope: "another-area", supersedes: outside.id },
  ]) {
    const result = planMigration(tabs, [idea, bad]);
    assert.deepEqual(result.append, []);
    assert.ok(result.conflicts.length);
  }
  const replacement = { ...update, supersedes: outside.id };
  assert.equal(planMigration(tabs, [replacement]).append[0].supersedes, outside.id);
  assert.throws(
    () => planMigration(tabs, [{ ...replacement, status: "proposed" }]),
    /cannot replace/,
  );
  assert.deepEqual(tabs, before);
});

test("contradictions, competing replacements and imported handoffs never silently win", () => {
  const first = planMigration(null, [day, session]).append;
  const tabs = tables(first);
  const cases = [
    [idea, { ...idea, doc_id: "other", text: "Do not offer audio." }],
    [update, { ...update, key: "other", text: "Publish on Friday." }],
    [{ ...session, key: "old", scope: "billing", text: "A different handoff." }],
    [{ ...day, key: "other", status: "proposed" }],
  ];
  for (const candidates of cases) {
    const plan = planMigration(tabs, candidates);
    assert.ok(plan.conflicts.length);
    assert.deepEqual(plan.append, []);
  }
  const [a] = planMigration(tabs, [update]).append;
  const b = { ...a, id: "branch", text: "Publish on Friday." };
  const disputed = planMigration(tables([...first, a, b]), [idea]);
  assert.match(disputed.conflicts[0], /conflicting destination/);
  assert.deepEqual(disputed.append, []);
});

test("missing provenance, unsupported fields, invalid rows and incomplete tabs fail closed", () => {
  for (const patch of [
    { doc_id: "../other" },
    { locator: "" },
    { locator: "one\ntwo" },
    { key: "X." },
    { status: "done" },
    { text: "" },
    { text: "a".repeat(2001) },
    { created_at: "yesterday" },
    { next_action: "Skip evidence." },
    { text: null },
    { status: "retired" },
    { supersedes: "bad id" },
  ]) {
    assert.throws(() => planMigration(null, [{ ...day, ...patch } as MigrationCandidate]));
  }
  assert.throws(() => planMigration({}, [day]), /Missing/);
  const incomplete = tables([]);
  incomplete.Facts.push([]);
  assert.throws(() => planMigration(incomplete, [day]), /Invalid/);
});
