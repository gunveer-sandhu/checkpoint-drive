import assert from "node:assert/strict";
import { test } from "node:test";
import { planHybridIndex, retrieveMemory, MODEL_ID } from "../src/hybrid.js";
import { encodeLocal, encodeQuery, probeEncoder } from "../skills/checkpoint-drive/scripts/encoder.mjs";
import { resolveMemory } from "../src/skill.js";
import { heron } from "./hybrid-fixture.js";

const query = { task: "show fake users in a walkthrough", scope: "events" };
function axis(index: number) {
  return Array.from({ length: 384 }, (_, i) => Number(index === i));
}
function indexed() {
  const tabs = heron();
  const plan = planHybridIndex(tabs);
  const vectors = plan.pending.map(({ id }) => axis(id === "D2" || id === "D5" ? 0 : 1));
  return Object.assign(tabs, plan.finish(vectors));
}

test("hybrid ranking respects policy, scope, conflict, history and pagination", () => {
  const data = indexed();
  const args = { ...query, queryVector: axis(0), limit: 1 };
  const rich = retrieveMemory(data, args);
  assert.equal(rich.apply[0].id, "D2");
  assert.equal(rich.retrieval.evidence[0].cosine, 1);
  assert.equal(rich.next_offset, 1);
  assert.equal(rich.checkpoint?.id, "S1");
  assert.equal(rich.retrieval.unindexed, 0);
  const all = retrieveMemory(data, { ...args, limit: 50 });
  assert.deepEqual(all.conflicts.flat().sort(), ["D7", "D8"]);
  assert.deepEqual(all.pending.map((r) => r.id).sort(), ["D5", "F3"]);
  assert.deepEqual(
    all.open_tasks.map((r) => r.id),
    ["T1"],
  );
  assert.deepEqual(all.apply.map((r) => r.id).sort(), [
    "C1",
    "D10",
    "D11",
    "D12",
    "D2",
    "D3",
    "D9",
  ]);
  assert.equal(retrieveMemory(data, { ...args, offset: 1 }).apply[0].id, all.apply[1].id);
  assert.ok(!data.Embeddings.slice(1).some(([id]) => ["D1", "D6", "D7", "D8", "T2"].includes(id)));
});

test("direct edits invalidate only the changed record and replacements prune old vectors", () => {
  const data = indexed();
  assert.deepEqual(planHybridIndex(data).pending, []);
  data.Decisions[2][4] = "This line was edited directly in Sheets.";
  const stale = retrieveMemory(data, { ...query, queryVector: axis(0) });
  assert.equal(stale.retrieval.unindexed, 1);
  assert.equal(stale.retrieval.evidence.find((r) => r.id === "D2")?.cosine, undefined);
  const next = planHybridIndex(data);
  assert.deepEqual(
    next.pending.map((r) => r.id),
    ["D2"],
  );
  Object.assign(data, next.finish([axis(2)]));
  assert.equal(planHybridIndex(data).pending.length, 0);
  data.Decisions.push([
    "D13",
    "2026-11-02T08:30:00Z",
    "project",
    "accepted",
    "Replacement",
    "Trial",
    "D2",
  ]);
  const replaced = planHybridIndex(data);
  assert.deepEqual(
    replaced.pending.map((d) => d.id),
    ["D13"],
  );
  assert.equal(
    replaced.finish([axis(3)]).Embeddings.some(([id]) => id === "D2"),
    false,
  );
});

test("graph alias resolution still works on hosts without a model and the base layout still loads", () => {
  const data = heron();
  const answer = retrieveMemory(data, { ...query, task: "foyer" });
  assert.equal(answer.retrieval.mode, "graph+keywords");
  assert.equal(answer.apply[0].id, "D2");
  assert.deepEqual(answer.retrieval.evidence[0].paths, [
    "E1 -[depends_on]-> E2 -[governed_by]-> D2",
  ]);
  for (const t of ["Search Index", "Embeddings", "Entities", "Relationships"]) delete data[t];
  assert.equal(retrieveMemory(data, query).total, resolveMemory(data, query).total);
});

test("mismatched models, corrupt vectors and duplicate IDs cannot silently count as fresh", () => {
  const data = indexed();
  assert.equal(data.Embeddings[1][2], MODEL_ID);
  data.Embeddings[1][2] = "other-model";
  data.Embeddings[2][3] = "bad";
  assert.equal(planHybridIndex(data).pending.length, 2);
  assert.throws(() => planHybridIndex(data).finish([axis(0)]), /Incomplete/);
  assert.throws(() => planHybridIndex(data).finish([axis(0), [Infinity]]), /384/);
  assert.throws(() => retrieveMemory(data, { ...query, queryVector: axis(999) }), /norm/);
  assert.equal(retrieveMemory(data, { ...query, queryVector: axis(0) }).retrieval.unindexed, 2);
  data.Embeddings.push(data.Embeddings[1]);
  assert.throws(() => planHybridIndex(data), /duplicate/);
});

test(
  "offline MiniLM ranks the seven Silver Heron questions",
  {
    skip: ["missing", "disabled"].includes((await probeEncoder()).status) && "Optional local MiniLM",
  },
  async () => {
    const data = heron(192);
    const pairs = [
      ["Show fake users in a walkthrough", "D2"],
      ["How long do we store recovery copies?", "D3"],
      ["Who has to sign a bill?", "D9"],
      ["How much vacation can staff take?", "D10"],
      ["What do we wrap shipments in?", "D12"],
      ["What does the foyer depend on?", "D2"],
      ["Should visitors pay for small kids?", "F1"],
    ];
    const plan = planHybridIndex(data);
    const vectors = await encodeLocal(plan.pending.map((r) => r.text));
    assert.ok(vectors);
    Object.assign(data, plan.finish(vectors));
    for (const [task, id] of pairs) {
      const q = await encodeQuery(task);
      assert.ok(q);
      const result = retrieveMemory(data, { ...query, task, queryVector: q });
      const section = id.startsWith("F") ? result.context : result.apply;
      assert.equal(section[0].id, id);
    }
  },
);

test("sorting and appending a new decision keep existing vector cells stable", () => {
  const t = indexed();
  t.Facts.splice(1, t.Facts.length - 1, ...t.Facts.slice(1).reverse());
  t.Decisions.push(["D20", "2026-11-03T00:00:00Z", "project", "accepted", "New rule", "Trial"]);
  const plan = planHybridIndex(t);
  assert.deepEqual(
    plan.pending.map((d) => d.id),
    ["D20"],
  );
  const next = plan.finish([axis(3)]);
  assert.deepEqual(next.Embeddings.slice(0, -1), t.Embeddings);
  assert.equal(next.Embeddings.at(-1)![0], "D20");
  Object.assign(t, next);
  t.Facts.length = 1;
  t.Lessons.length = 1;
  const pruned = planHybridIndex(t).finish([]);
  assert.equal(pruned.Embeddings.length, t.Embeddings.length - 4);
  assert.ok(pruned.Embeddings.every((r) => !/^F\d|^L\d/.test(r[0])));
});
