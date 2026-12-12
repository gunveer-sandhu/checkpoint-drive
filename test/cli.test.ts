import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
// A regular file cannot contain credentials. Keep even accidental reads away
// from the developer's real configuration during black-box tests.
const env = { HOME: cli, USERPROFILE: cli, CHECKPOINT_DRIVE_HOME: cli };
const run = promisify(execFile);
const demo = (...args: string[]) =>
  run(process.execPath, [cli, "--demo", ...args], { env, timeout: 30_000 });

test("CLI resumes by conversational project name and prints clean JSON", async () => {
  const { stdout } = await demo("resume_project", '{"project":"Project Atlas"}');
  const briefing = JSON.stringify(JSON.parse(stdout));
  assert.match(briefing, /PostgreSQL/i);
  assert.doesNotMatch(briefing, /SQLite/i);
});

test("CLI returns a failing exit status for malformed input and missing projects", async () => {
  const failed = ({ code }: { code?: unknown }) => typeof code === "number" && code > 0;
  await assert.rejects(demo("resume_project", "{"), failed);
  await assert.rejects(demo("resume_project", '{"project":"Unknown project 851"}'), failed);
});

test("stdio MCP can create, revise, checkpoint and resume without crossing projects", async (t) => {
  const client = new Client({ name: "checkpoint-integration-test", version: "1.0" });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [cli, "--demo", "serve"],
      env,
    }),
  );

  const { tools } = await client.listTools();
  for (const name of [
    "list_projects",
    "create_project",
    "resume_project",
    "recall",
    "remember",
    "supersede",
    "checkpoint",
  ]) {
    assert.ok(
      tools.some((tool) => tool.name === name),
      `Missing MCP tool ${name}`,
    );
  }

  const call = async (name: string, args: Record<string, unknown>, expectError = false) => {
    const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
    assert.equal(Boolean(result.isError), expectError, JSON.stringify(result.content));
    if (expectError) return;
    if (result.structuredContent) return result.structuredContent;
    const block = result.content[0];
    assert.equal(block.type, "text");
    return JSON.parse(block.text) as unknown;
  };

  const project = "Northwind Observatory";
  const source = "User approved this in the fictional planning meeting";
  const initial = "Deliver the report every Tuesday.";
  const revision = "Deliver the report every Thursday.";
  const next = "Prepare the next report draft.";
  const receipt = z.object({ record: z.object({ id: z.string().min(1) }) });

  await call("resume_project", { project }, true);
  await call("create_project", { name: project });
  const list = z
    .object({ projects: z.array(z.object({ name: z.string() })) })
    .parse(await call("list_projects", {}));
  assert.ok(list.projects.some((p) => p.name === project));

  const accepted = { project, status: "accepted", source };
  const first = receipt.parse(
    await call("remember", {
      ...accepted,
      kind: "decision",
      text: initial,
    }),
  );
  const change = { ...accepted, id: first.record.id, text: revision };
  const second = receipt.parse(await call("supersede", change));
  assert.notEqual(second.record.id, first.record.id);
  await call("supersede", { ...change, text: "Conflicting stale edit" }, true);

  await call("checkpoint", { project, summary: "Schedule settled.", next_action: next });
  const resume = JSON.stringify(await call("resume_project", { project, task: "Prepare the report" }));
  assert.ok(resume.includes(revision));
  assert.ok(resume.includes(next));
  assert.ok(!resume.includes(initial));
  assert.ok(!resume.includes("Conflicting stale edit"));
  assert.ok(
    !JSON.stringify(await call("resume_project", { project: "Project Atlas" })).includes(revision),
  );

  const records = z.object({ records: z.array(z.object({ id: z.string() })) });
  const query = { project, kind: "decision", query: "report" };
  const current = records.parse(await call("recall", query));
  assert.deepEqual(
    current.records.map((r) => r.id),
    [second.record.id],
  );
  const history = records.parse(await call("recall", { ...query, include_history: true }));
  assert.deepEqual(
    new Set(history.records.map((r) => r.id)),
    new Set([first.record.id, second.record.id]),
  );
});

test("the demo Atlas ID survives separate CLI processes. Read-only mode blocks mutations", async () => {
  const { stdout } = await demo("list_projects");
  const { id } = JSON.parse(stdout).projects[0];
  const result = await demo("--read-only", "resume_project", JSON.stringify({ project: "id:" + id }));
  assert.equal(JSON.parse(result.stdout).project.name, "Atlas");
  await assert.rejects(demo("--read-only", "create_project", '{"name":"Blocked"}'), /Write blocked/);
});

test("CLI supports JSON on stdin using a trailing dash", async () => {
  const child = run(process.execPath, [cli, "--demo", "resume_project", "-"], { env, timeout: 30_000 });
  child.child.stdin!.end('{"project":"Atlas"}');
  assert.equal(JSON.parse((await child).stdout).project.name, "Atlas");
});

test("read-only MCP exposes only the three inspection tools", async (t) => {
  const client = new Client({ name: "readonly", version: "1.0" });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [cli, "--demo", "--read-only", "serve"],
      env,
    }),
  );
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["list_projects", "recall", "resume_project"]);
  assert.ok(tools.every((t) => t.annotations?.readOnlyHint));
});
