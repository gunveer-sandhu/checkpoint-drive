import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeLocal, encodeQuery, probeEncoder } from "../skills/checkpoint-drive/scripts/encoder.mjs";
import { planHybridIndex, retrieveMemory } from "../src/hybrid.js";
import { COLUMNS, TABS } from "../src/store.js";

const skip = ["missing", "disabled"].includes((await probeEncoder()).status) && "Optional local MiniLM";
const walkthrough = "Show fake users in a walkthrough";
const demo = "Use synthetic customer data for product demonstrations.";
const arrival = "Ask arriving visitors to show the code LANTERN-73.";

function fixture(first: string, second: string) {
  const tables: Record<string, string[][]> = {};
  for (const title of Object.values(TABS)) tables[title] = [[...COLUMNS]];
  tables.Decisions.push(
    ["D7", "2026-12-01T00:00:00Z", "project", "accepted", first, "Test"],
    ["D11", "2026-12-02T00:00:00Z", "project", "accepted", second, "Test"],
  );
  return tables;
}

// Cosines relative to axis zero. Exercise the same quantization as a stored vector.
function vector(score: number) {
  return [score, Math.sqrt(1 - score * score), ...Array<number>(382).fill(0)];
}

function indexed(first: string, second: string, a: number, b: number) {
  const tables = fixture(first, second);
  const plan = planHybridIndex(tables);
  const vectors = plan.pending.map(({ id }) => vector(id === "D7" ? a : b));
  return Object.assign(tables, plan.finish(vectors));
}

test("one shared word cannot reverse a stronger semantic match", () => {
  for (const [task, target, distractor] of [
    [walkthrough, demo, arrival],
    [
      "How should we store tax receipts?",
      "Keep expense records for seven years.",
      "Store food in sealed containers.",
    ],
  ]) {
    const tables = indexed(target, distractor, 0.289, 0.279);
    const args = { task, queryVector: vector(1) };
    const result = retrieveMemory(tables, args);
    assert.deepEqual(
      result.apply.map((r) => r.id),
      ["D7", "D11"],
    );
    const [first, second] = result.retrieval.evidence;
    assert.ok(first.cosine! > second.cosine!);
    assert.equal(first.lexical, 0);
    assert.equal(second.lexical, 1 / 6);
    assert.equal(retrieveMemory(tables, { ...args, offset: 1, limit: 1 }).apply[0].id, "D11");
  }
});

test("single-word, identifier and multiple-term hits retain lexical weight", () => {
  const tables = indexed(
    "Use terminal Q57 for ticket refunds.",
    "Reverse charges at reception.",
    0.3,
    0.35,
  );
  for (const task of ["terminal", "Where is Q57 located?", "Check ticket refunds", "Recall D7."]) {
    assert.equal(retrieveMemory(tables, { task, queryVector: vector(1) }).apply[0].id, "D7", task);
  }
});

test("a lone hit breaks semantic ties and fallback still works without embeddings", () => {
  const tables = indexed(arrival, demo, 0.3, 0.3);
  for (const queryVector of [vector(1), undefined]) {
    const result = retrieveMemory(tables, { task: walkthrough, queryVector });
    assert.equal(result.apply[0].id, "D7");
    assert.equal(result.retrieval.mode, queryVector ? "hybrid" : "graph+keywords");
    const tied = retrieveMemory(tables, { task: "unrelated topic", queryVector });
    assert.equal(tied.apply[0].id, "D11");
  }
});

test("MiniLM finds the walkthrough policy ahead of a more recent leave policy", { skip }, async () => {
  const tables = fixture(demo, "Give employees twenty days of annual leave.");
  const task = "What information can go into our product walkthrough?";
  const plan = planHybridIndex(tables);
  const vectors = await encodeLocal(plan.pending.map((r) => r.text));
  assert.ok(vectors);
  Object.assign(tables, plan.finish(vectors));
  const result = retrieveMemory(tables, { task, queryVector: await encodeQuery(task) });
  assert.equal(result.retrieval.compared, 2);
  assert.equal(result.apply[0].id, "D7");
});

test(
  "local MiniLM still finds the demonstration rule after the arrival rule is indexed",
  { skip },
  async () => {
    const tables = fixture(demo, arrival);
    const plan = planHybridIndex(tables);
    const vectors = await encodeLocal(plan.pending.map((r) => r.text));
    const query = await encodeLocal([walkthrough]);
    assert.ok(vectors && query);
    Object.assign(tables, plan.finish(vectors));
    const result = retrieveMemory(tables, { task: walkthrough, queryVector: query[0] });
    assert.equal(result.retrieval.compared, 2);
    assert.equal(result.apply[0].id, "D7");
  },
);

test(
  "a lookup verb does not decide a near tie in a small MiniLM batch",
  { skip },
  async () => {
    const tables = fixture(demo, arrival);
    tables.Decisions[2][1] = tables.Decisions[1][1];
    tables.Decisions.push([
      "D5",
      tables.Decisions[1][1],
      "project",
      "accepted",
      "Give employees twenty days of annual leave.",
      "Test",
    ]);
    tables.Facts.push([
      "F1",
      tables.Decisions[1][1],
      "project",
      "confirmed",
      "The shuttle leaves every 12 minutes.",
      "Test",
    ]);
    const plan = planHybridIndex(tables);
    const vectors = await encodeLocal(plan.pending.map((r) => r.text));
    assert.ok(vectors);
    Object.assign(tables, plan.finish(vectors));
    const queryVector = await encodeQuery(walkthrough);
    const result = retrieveMemory(tables, { task: walkthrough, queryVector });
    assert.deepEqual(
      result.apply.slice(0, 2).map((r) => r.id),
      ["D7", "D11"],
    );
  },
);
