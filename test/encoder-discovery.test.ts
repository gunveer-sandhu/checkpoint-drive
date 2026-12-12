import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { encodeQuery, probeEncoder } from "../skills/checkpoint-drive/scripts/encoder.mjs";
import { planHybridIndex } from "../src/hybrid.js";
import { heron } from "./hybrid-fixture.js";

const cli = fileURLToPath(new URL("../skills/checkpoint-drive/scripts/hybrid.mjs", import.meta.url));
const posix = { skip: !["darwin", "linux"].includes(process.platform) && "POSIX interpreter stub" };

function isolate(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "encoder home "));
  const original = process.env;
  t.after(() => {
    process.env = original;
    rmSync(home, { recursive: true, force: true });
  });
  process.env = { HOME: home, LOCALAPPDATA: home, PATH: original.PATH };
  const root = process.platform === "darwin"
    ? join(home, "Library", "Application Support", "Checkpoint Drive")
    : join(home, ".local", "share", "checkpoint-drive");
  return { root, home, python: join(root, "venv", "bin", "python") };
}

// Exercise the real subprocess boundary, with no Python dependencies or downloaded weights.
function interpreter(path: string, model: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("--install") || args.at(-1) !== ${JSON.stringify(model)}) process.exit(1);
const texts = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
console.log(JSON.stringify(texts.map(() => [1, ...Array(383).fill(0)])));
`, { mode: 0o700 });
}

function run(op: "search" | "index", tables = heron()) {
  const sheets = Object.keys(tables).map((title, sheetId) => ({ title, sheetId, rowCount: 1000 }));
  return spawnSync(process.execPath, [cli, op], {
    input: JSON.stringify({ tables, sheets, task: "foyer" }),
    encoding: "utf8",
  });
}

test("missing and explicitly disabled encoders stay offline", async (t) => {
  isolate(t);
  assert.deepEqual(await probeEncoder(), { source: "none", status: "missing" });
  process.env.CHECKPOINT_MODEL_DIR = "";
  assert.deepEqual(await probeEncoder(), { source: "environment", status: "disabled" });
  assert.equal(await encodeQuery("foyer"), undefined);
});

test("a fresh process discovers the local model for indexing and retrieval", posix, async (t) => {
  const { root, python } = isolate(t);
  const model = join(root, "model");
  mkdirSync(model, { recursive: true });
  interpreter(python, model);
  assert.deepEqual(await probeEncoder(), { source: "automatic", status: "ready" });
  const index = run("index");
  assert.equal(index.status, 0, index.stderr);
  const tables = heron();
  const plan = planHybridIndex(tables);
  assert.equal(JSON.parse(index.stdout).encoded, plan.pending.length);
  Object.assign(tables, plan.finish(plan.pending.map(() => [1, ...Array(383).fill(0)])));
  const search = run("search", tables);
  assert.equal(search.status, 0, search.stderr);
  assert.equal(JSON.parse(search.stdout).retrieval.mode, "hybrid");
  const readiness = () => {
    const result = spawnSync(process.execPath, [join(dirname(cli), "readiness.mjs")], {
      input: JSON.stringify({ tables, sync: null }),
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(readiness().vectorSearch, "ready");
  tables.Decisions[2][4] = "Edited in Sheets.";
  assert.equal(readiness().vectorSearch, "partial");
  process.env.CHECKPOINT_MODEL_DIR = "";
  assert.equal(readiness().vectorSearch, "model-unavailable");
  assert.equal(JSON.parse(run("search", tables).stdout).retrieval.mode, "graph+keywords");
});

test("an incomplete installation degrades on read and cannot write a partial index", posix, async (t) => {
  const { root, python } = isolate(t);
  mkdirSync(join(root, "model"), { recursive: true });
  interpreter(python, "different model");
  assert.deepEqual(await probeEncoder(), { source: "automatic", status: "unavailable" });
  assert.equal(await encodeQuery("foyer"), undefined);
  const index = run("index");
  assert.equal(index.status, 1);
  assert.equal(index.stdout, "");
  assert.match(index.stderr, /working local model/);
  assert.ok(!index.stderr.includes(root));
});

test("explicit configuration takes precedence and reports runtime failure", posix, async (t) => {
  const { root, python, home } = isolate(t);
  mkdirSync(join(root, "model"), { recursive: true });
  interpreter(python, join(root, "model"));
  process.env.CHECKPOINT_MODEL_DIR = join(home, "custom");
  process.env.CHECKPOINT_PYTHON = join(home, "custom-venv", "python");
  interpreter(process.env.CHECKPOINT_PYTHON, process.env.CHECKPOINT_MODEL_DIR);
  assert.deepEqual(await probeEncoder(), { source: "environment", status: "ready" });
  process.env.CHECKPOINT_MODEL_DIR = join(home, "incorrect");
  assert.deepEqual(await probeEncoder(), { source: "environment", status: "unavailable" });
  await assert.rejects(encodeQuery("foyer"), /Local MiniLM failed/);
});
