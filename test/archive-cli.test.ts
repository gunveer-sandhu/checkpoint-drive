import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { heron } from "./hybrid-fixture.js";

const cli = fileURLToPath(
  new URL("../skills/checkpoint-drive/scripts/archive-cli.mjs", import.meta.url),
);
const run = (op: string, data: object) =>
  spawnSync(process.execPath, [cli, op], {
    input: JSON.stringify(data),
    encoding: "utf8",
  });
test("the connector CLI validates the actual archived rows and searches them only on request", () => {
  const tables = heron();
  const row = [
    "S0",
    "2026-10-01T00:00:00Z",
    "project",
    "checkpoint",
    "Old schedule",
    "Test",
    "",
    "Review timing.",
  ];
  tables.Sessions.push(row);
  const sheets = Object.keys(tables).map((title, sheetId) => ({
    title,
    sheetId,
    rowCount: 100,
    columnCount: 26,
  }));
  const proc = run("plan", { tables, sheets });
  assert.equal(proc.status, 0, proc.stderr);
  const plan = JSON.parse(proc.stdout);
  assert.equal(plan.moved, 1);
  assert.equal(plan.requests.at(-1).deleteDimension.range.startIndex, 2);
  assert.equal(plan.before, JSON.parse(run("plan", { tables, sheets }).stdout).before);
  tables.Sessions.pop();
  const archive = [tables.Sessions[0], row];
  const after = { tables, archive, after: plan.after };
  assert.ok(JSON.parse(run("verify", after).stdout).verified);
  const recall = run("recall", { ...after, query: { id: "S0" } });
  assert.equal(JSON.parse(recall.stdout).records[0].text, "Old schedule");
  row[4] = "Altered";
  assert.notEqual(run("verify", after).status, 0);
});
