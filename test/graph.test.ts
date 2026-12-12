import assert from "node:assert/strict";
import { test } from "node:test";
import { ENTITY_HEADER, graphContext, RELATION_HEADER } from "../src/graph.js";
import { inspect } from "../src/history.js";
import type { Row } from "../src/store.js";

function record(id: string, changes: Partial<Row> = {}): Row {
  return {
    id,
    kind: "decision",
    created_at: "2026-06-01T00:00:00Z",
    scope: "project",
    status: "accepted",
    text: "A fictional decision.",
    source: "Atlas",
    supersedes: "",
    next_action: "",
    open_questions: "",
    ...changes,
  };
}

const records = ["D-1", "D-2", "D-3"].map((id) => record(id));
const ids = new Set(records.map((row) => row.id));
const tables = {
  Entities: [ENTITY_HEADER, ["E-DB", "PostgreSQL", "Postgres| Primary DB |C++", "project"]],
  Relationships: [
    RELATION_HEADER,
    ["D-1", "uses", "E-DB"],
    ["D-1", "affects", "D-2"],
    ["D-2", "depends_on", "D-1"],
    ["D-2", "related_to", "D-3"],
  ],
};

test("graph matches whole names and aliases and traces two hops in either direction", () => {
  for (const q of ["Postgres", "postgreSQL", "PRIMARY   db?", "Fix C++", "What uses E-DB?"]) {
    const result = graphContext(tables, records, ids, q);
    assert.deepEqual([...result.scores.keys()], ["D-1", "D-2"]);
    assert.ok(result.scores.get("D-1")! > result.scores.get("D-2")!);
    assert.deepEqual(result.paths.get("D-2"), ["E-DB <-[uses]- D-1 -[affects]-> D-2"]);
  }
  assert.equal(graphContext(tables, records, ids, "PostgresApp D-12").scores.size, 0);
  const explicit = graphContext(tables, records, ids, "Review D-1.");
  assert.equal(explicit.scores.get("D-1"), 1);
  assert.deepEqual(explicit.paths.get("D-3"), ["D-1 -[affects]-> D-2 -[related_to]-> D-3"]);
});

test("semantic roots offer new neighbor evidence without promoting themselves or taking priority", () => {
  const seeds = ["D-2", "D-2", "unknown"];
  const neighbors = graphContext(tables, records, ids, "impact", undefined, seeds);
  assert.deepEqual([...neighbors.scores.keys()], ["D-1", "D-3"]);
  const named = graphContext(tables, records, ids, "Postgres", undefined, seeds);
  assert.deepEqual(named.paths.get("D-1"), ["E-DB <-[uses]- D-1"]);
  assert.ok(named.scores.get("D-1")! > neighbors.scores.get("D-1")!);
  assert.ok(named.scores.has("D-3"));
});

test("no stale, disputed, closed or out-of-scope path reaches a live decision", () => {
  const rows = [
    ...records,
    record("old"),
    record("left", { supersedes: "old" }),
    record("right", { supersedes: "old" }),
    record("other", { scope: "finances" }),
    record("closed", { kind: "task", status: "done" }),
  ];
  const history = inspect(rows);
  const current = new Set([...history.visible].filter((id) => !history.disputed.has(id)));
  const excluded = ["old", "left", "right", "other", "closed", "secret"];
  const graph = {
    Entities: [ENTITY_HEADER, ["secret", "Accounts", "", "finances"]],
    Relationships: [
      RELATION_HEADER,
      ...excluded.flatMap((id) => [
        ["D-1", "uses", id],
        [id, "affects", "D-2"],
      ]),
    ],
  };
  const context = graphContext(graph, rows, current, "D-1 Accounts", "HR", excluded);
  assert.deepEqual([...context.paths], [["D-1", ["D-1"]]]);
});

test("optional tabs, trailing cell padding and duplicate links work without mutating input", () => {
  assert.equal(graphContext({}, records, ids, "project").scores.size, 0);
  const edge = ["D-1", "derived_from", "D-2", ""];
  const graph = { Relationships: [[...RELATION_HEADER, ""], edge, edge, ["", "", ""]] };
  const before = structuredClone(graph);
  const result = graphContext(graph, records, ids, "D-1");
  assert.deepEqual(result.paths.get("D-2"), ["D-1 -[derived_from]-> D-2"]);
  assert.deepEqual(before, graph);
});

test("reject invalid schemas, ID collisions, dangling links and attempted history overrides", () => {
  for (const Entities of [
    [],
    [["name", "id", "aliases", "scope"]],
    [ENTITY_HEADER, ["D-1", "Alias", "", "project"]],
    [...tables.Entities, ...tables.Entities.slice(1)],
    [ENTITY_HEADER, ["A", "Name", ""]],
    [ENTITY_HEADER, ["A", "Name", "one||two", "project"]],
    [ENTITY_HEADER, ["A", "Name", "", "project", "extra"]],
    [ENTITY_HEADER, [], ["A", "Name", "", "project"]],
  ]) {
    assert.throws(() => graphContext({ Entities }, records, ids, ""), /Entities/);
  }
  for (const edge of [
    ["D-1", "uses", "missing"],
    ["D-1", "uses", "D-1"],
    ["D-1", "supersedes", "D-2"],
    ["D-1", "unknown", "D-2"],
  ]) {
    const bad = { Relationships: [RELATION_HEADER, edge] };
    assert.throws(() => graphContext(bad, records, ids, ""), /Relationships/);
  }
});
