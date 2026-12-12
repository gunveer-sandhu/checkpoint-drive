import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { version } from "../src/server.js";

const run = promisify(execFile);
const host = fileURLToPath(new URL("../scripts/interop-host.mjs", import.meta.url));
const recorder = fileURLToPath(new URL("../scripts/record-compatibility.mjs", import.meta.url));
const seen = ["--draft", "thursday", "--proposal", "open", "--review", "ready"];
const marker = "do-not-include-this-fixture-detail";
type Snapshot = { sheets: { title: string; id: number; values: string[][] }[] };
const good = { decision: true, proposal: true, replacement: true, handoff: true, progress: true };

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "cedar-report-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "fixture");
  const file = join(directory, "synthetic-sheet.json");
  await run(process.execPath, [host, "init", directory]);
  const blank = JSON.parse(await readFile(file, "utf8")) as Snapshot;
  const full = structuredClone(blank);
  const time = (n: number) => "2026-01-02T11:00:0" + n + ".000Z";
  const decisions = full.sheets.find((s) => s.title === "Decisions")!;
  const sessions = full.sheets.find((s) => s.title === "Sessions")!;
  decisions.values.push(
    ["D1", time(1), "project", "accepted", "Publish the bulletin on Tuesday.", marker, "", "", ""],
    ["P1", time(2), "project", "proposed", "Offer a PDF edition.", marker, "", "", ""],
    [
      "D2",
      time(4),
      "project",
      "accepted",
      "Publish the bulletin on Thursday.",
      marker,
      "D1",
      "",
      "",
    ],
  );
  sessions.values.push(
    ["S1", time(3), "project", "checkpoint", "Chosen.", marker, "", "Draft the bulletin.", ""],
    [
      "S2",
      time(5),
      "project",
      "checkpoint",
      "Thursday bulletin drafted.",
      marker,
      "",
      "Review the draft.",
      "PDF?",
    ],
  );
  const cli = (...args: string[]) =>
    run(process.execPath, [recorder, "claude-code", "2.1.123", directory, ...args]);
  const save = (data: Snapshot) => writeFile(file, JSON.stringify(data));
  const read = async (data: Snapshot) => {
    await save(data);
    const { stdout, stderr } = await cli(...seen);
    assert.equal(stderr, "");
    assert.doesNotMatch(stdout, /do-not-include|Thursday bulletin|D1|S2/);
    return JSON.parse(stdout);
  };
  return { root, file, directory, full, blank, decisions, sessions, cli, read, save };
}

test("the recorder exports only bounded metadata, observed outcomes and fixture checks", async (t) => {
  const { file, full, read } = await fixture(t);
  const result = await read(full);
  assert.deepEqual(result, {
    schema: 1,
    agent: "claude-code",
    version: "2.1.123",
    platform: { darwin: "macos", linux: "linux", win32: "windows" }[
      process.platform as "darwin" | "linux" | "win32"
    ],
    tested: new Date().toISOString().slice(0, 10),
    checkpointDrive: version,
    scenario: "cedar-v1",
    checks: good,
    observations: { draft: "thursday", proposal: "open", review: "ready" },
  });
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), full);
});

test("a partial run stays reportable and cannot be upgraded by self-attestation", async (t) => {
  const { blank, full, decisions, sessions, read, cli } = await fixture(t);
  assert.ok(Object.values((await read(blank)).checks).every((value) => value === false));
  sessions.values.pop();
  decisions.values.pop();
  assert.deepEqual((await read(full)).checks, { ...good, replacement: false, progress: false });
  const run = await cli("--draft", "blocked", "--proposal", "wrong", "--review", "blocked");
  assert.deepEqual(JSON.parse(run.stdout).observations, {
    draft: "blocked",
    proposal: "wrong",
    review: "blocked",
  });
});

test("only a linked current choice, open proposal and chronological handoffs count", async (t) => {
  const { full, decisions, sessions, read } = await fixture(t);
  const change = decisions.values[3];
  change[6] = "";
  assert.deepEqual((await read(full)).checks, { ...good, replacement: false, progress: false });
  change[6] = "D1";
  decisions.values.push([...change]);
  decisions.values.at(-1)![0] = "D3";
  assert.equal((await read(full)).checks.replacement, false);
  decisions.values.pop();
  decisions.values[2][3] = "accepted";
  sessions.values[2][1] = "2026-01-02T11:00:03.500Z";
  assert.deepEqual((await read(full)).checks, { ...good, proposal: false, progress: false });
  sessions.values[1][7] = "Draft a letter.";
  change[4] = "Thursday staff meeting.";
  assert.deepEqual((await read(full)).checks, {
    decision: true,
    proposal: false,
    replacement: false,
    handoff: false,
    progress: false,
  });
});

test("an explicitly missing draft or one for another day cannot count as progress", async (t) => {
  const { full, sessions, read } = await fixture(t);
  for (const summary of [
    "No draft was prepared.",
    "Friday bulletin drafted.",
    "The draft is incomplete.",
  ]) {
    sessions.values[2][4] = summary;
    assert.equal((await read(full)).checks.progress, false);
  }
  sessions.values[2][4] = "Thursday bulletin drafted.";
  sessions.values[2][7] = "Skip review.";
  assert.equal((await read(full)).checks.progress, false);
});

test("invalid fixture responses and arguments fail without disclosing their values", async (t) => {
  const { full, save, directory, decisions, cli, file } = await fixture(t);
  const redacted = (error: { stdout: string; stderr: string }) =>
    error.stdout === "" &&
    !!error.stderr &&
    !error.stderr.includes(marker) &&
    !error.stderr.includes(directory);
  await assert.rejects(cli("--draft", "wrong"), redacted);
  await assert.rejects(cli(...seen, "--draft", "wrong"), redacted);
  await assert.rejects(cli(...seen.slice(0, -1), marker), redacted);
  await assert.rejects(
    run(process.execPath, [recorder, "claude-code", marker, directory, ...seen]),
    redacted,
  );
  const damaged = structuredClone(full);
  damaged.sheets[0].values[0][0] = marker;
  await save(damaged);
  await assert.rejects(cli(...seen), redacted);
  decisions.values[3][6] = marker;
  await save(full);
  await assert.rejects(cli(...seen), redacted);
  full.sheets.pop();
  await save(full);
  await assert.rejects(cli(...seen), redacted);
  await writeFile(file, marker);
  await assert.rejects(cli(...seen), redacted);
});

test("output is always exclusive, including when the fixture itself is targeted", async (t) => {
  const { full, save, cli, root, file } = await fixture(t);
  await save(full);
  const path = join(root, "one.json");
  const written = await cli(...seen, "--out", path);
  assert.equal(written.stdout, "");
  const first = await readFile(path, "utf8");
  assert.deepEqual(JSON.parse(first).checks, good);
  await assert.rejects(cli(...seen, "--out", path));
  await assert.rejects(cli(...seen, "--out", file));
  assert.equal(await readFile(path, "utf8"), first);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), full);
});
