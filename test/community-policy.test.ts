import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const release = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
const tool = fileURLToPath(new URL("../scripts/compatibility.mjs", import.meta.url));
const host = fileURLToPath(new URL("../scripts/interop-host.mjs", import.meta.url));
const date = new Date().toISOString().slice(0, 10);
const agent = {
  id: "fixture-client",
  issue: 42,
  name: "Fixture Client",
  docs: "https://example.org/setup",
  note: "Use only the fixture.",
};
const json = (d: unknown) => JSON.stringify(d, null, 2) + "\n";
const event = {
  pull_request: {
    body: "Refs #42\n\n- [x] I ran the fictional test and reviewed the result for private data.",
  },
};
const sample = {
  schema: 1,
  agent: agent.id,
  version: "2.1.2",
  platform: "linux",
  tested: date,
  checkpointDrive: release,
  scenario: "cedar-v1",
  checks: { decision: true, proposal: true, replacement: true, handoff: true, progress: true },
  observations: { draft: "thursday", proposal: "open", review: "ready" },
};
const path = "compatibility/reports/" + agent.id + "/" + date + "-linux-2.1.2.json";

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "cedar-guard-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (path: string, data: string) => writeFileSync(join(cwd, path), data);
  const run = (cmd: string, ...args: string[]) =>
    execFileSync(cmd, args, {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      },
    });
  const cli = (...args: string[]) => run(process.execPath, tool, ...args);
  const readme = () => readFileSync(join(cwd, "README.md"), "utf8");
  mkdirSync(join(cwd, "compatibility/reports", agent.id), { recursive: true });
  write("compatibility/agents.json", json([agent]));
  write("package.json", json({ version: release }));
  write("README.md", "Guide\n<!-- compatibility:start -->\n<!-- compatibility:end -->\n");
  cli("refresh");
  run("git", "init", "-q");
  const commit = () => {
    run("git", "add", "-A");
    run(
      "git",
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.org",
      "commit",
      "-qm",
      "fictional result",
    );
    return run("git", "rev-parse", "HEAD").trim();
  };
  const base = commit();
  const gate = (ref = base, body = event) => {
    write(".event.json", json(body));
    try {
      return cli("check", "--base", ref, "--event", ".event.json");
    } finally {
      rmSync(join(cwd, ".event.json"), { force: true });
    }
  };
  return { write, cli, readme, commit, gate, base, cwd, run };
}

test("the local pull request gate accepts the exact result and table, checks the issue reference and preserves history", (t) => {
  const f = fixture(t);
  f.write(path, json(sample));
  assert.throws(() => f.cli("check"), /table is stale/);
  f.cli("refresh");
  const first = f.commit();
  assert.match(f.gate(), /1 reports/);
  assert.match(f.readme(), /Pass reported/);
  assert.throws(() => f.gate(f.base, { pull_request: { body: "Refs #42" } }), /declaration/);
  assert.throws(
    () => f.gate(f.base, { pull_request: { body: "No issue" } }),
    /Link the testing issue/,
  );
  f.write(path, json({ ...sample, checks: { ...sample.checks, proposal: false } }));
  f.cli("refresh");
  f.commit();
  assert.throws(() => f.gate(first), /Never edit/);
  rmSync(join(f.cwd, path));
  f.cli("refresh");
  f.commit();
  assert.throws(() => f.gate(first), /Do not delete/);
});

test("the roster links the correct issue and rejects mismatched or ambiguous PR references", (t) => {
  const f = fixture(t);
  assert.ok(
    f.readme().includes("[#42](https://github.com/gunveer-sandhu/checkpoint-drive/issues/42)"),
  );
  f.write(path, json(sample));
  f.cli("refresh");
  f.commit();
  for (const ref of ["Refs #43", "Refs #42\nRefs #43", "Refs #420"]) {
    const body = event.pull_request.body.replace("Refs #42", ref);
    assert.throws(() => f.gate(f.base, { pull_request: { body } }), /Refs #42/);
  }
  const body = event.pull_request.body.replaceAll("\n", "\r\n");
  assert.match(f.gate(f.base, { pull_request: { body } }), /1 reports/);
  f.write("compatibility/agents.json", json([agent, { ...agent, id: "other-fixture" }]));
  assert.throws(() => f.cli("check"), /duplicate agent entry/);
});

test("contributors cannot add arbitrary text, a fabricated status or a second report", (t) => {
  const f = fixture(t);
  for (const value of [
    { ...sample, notes: "private fixture" },
    { ...sample, status: "Verified" },
    { ...sample, tested: "2099-01-01" },
    { ...sample, tested: "2025-02-29" },
    { ...sample, platform: "test" },
    { ...sample, checks: { ...sample.checks, decision: "yes" } },
    { ...sample, checks: { ...sample.checks, decision: false } },
    { ...sample, checks: { ...sample.checks, replacement: false } },
    { ...sample, observations: { ...sample.observations, draft: "yes" } },
    { ...sample, version: "2.1.2 extra" },
    { ...sample, agent: "not-registered" },
  ]) {
    f.write(path, json(value));
    assert.throws(() => f.cli("refresh"));
  }
  f.write(path, json(sample));
  f.write(path.replace("linux", "windows"), json({ ...sample, platform: "windows" }));
  f.cli("refresh");
  f.commit();
  assert.throws(() => f.gate(), /only add one result/);
});

test("a valid failure is mergeable but manual README edits and unrelated code are rejected", (t) => {
  const f = fixture(t);
  f.write(path, json({ ...sample, observations: { ...sample.observations, review: "wrong" } }));
  f.cli("refresh");
  f.commit();
  assert.match(f.gate(), /1 reports/);
  assert.match(f.readme(), /Needs follow-up/);
  f.write("README.md", "Promotional copy\n" + f.readme());
  f.commit();
  assert.throws(() => f.gate(), /Keep README changes/);
  f.write("code.js", "// unrelated");
  f.commit();
  assert.throws(() => f.gate(), /Submit code separately/);
});

test("the complete submit command handles a blocked client and refuses overwriting the result", (t) => {
  const f = fixture(t);
  const dir = join(f.cwd, "scratch");
  f.run(process.execPath, host, "init", dir);
  const args = [
    "submit",
    agent.id,
    "1.2.3",
    dir,
    "--draft",
    "blocked",
    "--proposal",
    "blocked",
    "--review",
    "blocked",
  ];
  assert.match(f.cli(...args), /Blocked/);
  assert.throws(() => f.cli(...args), /already exists/);
  rmSync(dir, { recursive: true });
  f.commit();
  assert.match(f.gate(), /1 reports/);
  assert.match(f.readme(), /Blocked/);
  assert.doesNotMatch(f.readme(), /Pass reported/);
  f.write("package.json", json({ version: "99.99.99" }));
  f.cli("refresh");
  assert.match(f.readme(), /Retest needed/);
  assert.match(f.cli("drafts"), /Test Fixture Client/);
});
