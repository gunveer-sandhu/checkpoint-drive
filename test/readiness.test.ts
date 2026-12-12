import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { HYBRID_HEADERS, inspectRetrieval, planHybridIndex } from "../src/hybrid.js";
import { heron } from "./hybrid-fixture.js";

const cli = fileURLToPath(new URL("../skills/checkpoint-drive/scripts/readiness.mjs", import.meta.url));
function run(input: unknown) {
  return spawnSync(process.execPath, [cli], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { CHECKPOINT_MODEL_DIR: "" },
  });
}

test("readiness separates a standard Sheet, an unknown link and an unlinked project", () => {
  const tables = heron();
  for (const title of Object.keys(HYBRID_HEADERS)) delete tables[title];
  const unknown = run({ tables });
  assert.equal(unknown.status, 0, unknown.stderr);
  assert.deepEqual(JSON.parse(unknown.stdout), {
    layout: "standard", graphLinks: 0, vectors: null,
    model: { source: "environment", status: "disabled" },
    vectorSearch: "off", cache: "unknown", sync: "unknown", pending: null, offline: null,
  });
  const unlinked = JSON.parse(run({ tables, sync: null }).stdout);
  assert.equal(unlinked.sync, "unlinked");
  assert.equal(unlinked.cache, "unlinked");
});

test("invalid extensions cannot hide a core failure or confer sync status", () => {
  const tables = heron();
  tables.Entities[0][0] = "wrong";
  assert.equal(JSON.parse(run({ tables }).stdout).layout, "invalid");
  delete tables.Embeddings;
  assert.equal(JSON.parse(run({ tables }).stdout).layout, "incomplete");
  assert.equal(run({ tables, sync: { status: "synced" } }).status, 1);
  tables.Decisions[1][0] = "private value";
  const failed = run({ tables });
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, "");
  assert.doesNotMatch(failed.stderr, /private value/);
});

test("readiness counts only active links and current, usable embeddings", () => {
  const tables = heron();
  tables.Relationships.push(["E1", "related_to", "D5"]); // proposal
  const blank = JSON.parse(run({ tables }).stdout);
  assert.equal(blank.graphLinks, 3);
  assert.equal(blank.vectorSearch, "needs-index");
  const plan = planHybridIndex(tables);
  const vectors = plan.pending.map(() => [1, ...Array(383).fill(0)]);
  Object.assign(tables, plan.finish(vectors));
  const count = plan.pending.length;
  assert.deepEqual(inspectRetrieval(tables).vectors, { eligible: count, current: count });
  tables.Decisions[2][4] = "Changed after indexing.";
  tables.Embeddings.find(([id]) => id === "D3")![3] = "bad vector";
  tables.Embeddings.find(([id]) => id === "D4")![2] = "other model";
  const modified = inspectRetrieval(tables);
  assert.deepEqual(modified.vectors, { eligible: count, current: count - 3 });
  tables.Relationships = [tables.Relationships[0], ["E1", "related_to", "D1"]];
  assert.equal(inspectRetrieval(tables).graphLinks, 0);
});
