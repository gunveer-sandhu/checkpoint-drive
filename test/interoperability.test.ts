import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

const host = fileURLToPath(new URL("../scripts/interop-host.mjs", import.meta.url));
const env = { HOME: host, USERPROFILE: host, CHECKPOINT_DRIVE_HOME: host };
const project = "Cedar Almanac";
const source = "Fictional planning meeting";
const file = (directory: string) => join(directory, "synthetic-sheet.json");

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "checkpoint-interop-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "fixture");
  await promisify(execFile)(process.execPath, [host, "init", directory], { env, timeout: 30_000 });
  return directory;
}

async function snapshot(directory: string) {
  return z
    .object({
      format: z.string(),
      sheets: z.array(
        z.object({ title: z.string(), id: z.number(), values: z.string().array().array() }),
      ),
    })
    .parse(JSON.parse(await readFile(file(directory), "utf8")));
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
  assert.ok(!result.isError, JSON.stringify(result.content));
  const block = result.content[0];
  assert.equal(block.type, "text");
  assert.ok(result.structuredContent);
  // Hosts consuming only text must see the same result as structured clients.
  assert.deepEqual(JSON.parse(block.text), result.structuredContent);
  return result.structuredContent;
}

async function session(
  directory: string,
  name: string,
  use: (client: Client) => Promise<void>,
  flag?: "--read-only" | "--cut-after-write",
) {
  const client = new Client({ name, version: "1" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [host, "serve", directory, ...(flag ? [flag] : [])],
        env,
      }),
    );
    assert.equal(client.getServerVersion()?.name, "checkpoint-drive");
    const { tools } = await client.listTools();
    assert.ok(tools.find((t) => t.name === "resume_project")?.annotations?.readOnlyHint);
    if (flag === "--read-only") {
      assert.deepEqual(tools.map((t) => t.name).sort(), [
        "list_projects",
        "recall",
        "resume_project",
      ]);
    } else {
      for (const op of ["remember", "supersede", "checkpoint"])
        assert.equal(tools.find((t) => t.name === op)?.annotations?.readOnlyHint, false);
    }
    await use(client);
  } finally {
    await client.close();
  }
}

test("independent stdio sessions and the standalone skill agree across a revision and handoff", async (t) => {
  const directory = await fixture(t);
  const decision = { project, status: "accepted", source };
  const next = "Draft one bulletin using the agreed weekday.";
  await session(directory, "planner", async (client) => {
    await call(client, "remember", {
      ...decision,
      kind: "decision",
      text: "Tuesday",
      request_id: "D1",
    });
    await call(client, "remember", {
      ...decision,
      kind: "decision",
      status: "proposed",
      text: "PDF edition",
      request_id: "P1",
    });
    await call(client, "checkpoint", {
      project,
      summary: "Weekday selected.",
      next_action: next,
      request_id: "S1",
    });
  });

  const item = z.object({ id: z.string(), text: z.string() });
  const brief = z.object({
    apply: z.array(item),
    pending: z.array(item),
    checkpoint: item.extend({ next_action: z.string() }),
  });
  await session(directory, "editor", async (client) => {
    const before = brief.parse(
      await call(client, "resume_project", { project: "Project " + project }),
    );
    assert.deepEqual(before.apply, [{ id: "D1", text: "Tuesday" }]);
    assert.equal(before.checkpoint.next_action, next);
    await call(client, "supersede", {
      ...decision,
      id: before.apply[0].id,
      text: "Thursday",
      request_id: "D2",
    });
  });

  // A skill-only host resolves the stored cells without the MCP transcript.
  const { sheets } = await snapshot(directory);
  const tabs = Object.fromEntries(sheets.map(({ title, values }) => [title, values]));
  const moduleURL = new URL("../skills/checkpoint-drive/scripts/resolve.mjs", import.meta.url);
  const skill = (await import(moduleURL.href)) as typeof import("../src/skill.js");
  const resolved = skill.resolveMemory(tabs);
  const current = brief.parse(resolved);
  assert.deepEqual(current.apply, [{ id: "D2", text: "Thursday" }]);
  assert.deepEqual(current.pending, [{ id: "P1", text: "PDF edition" }]);
  assert.equal(current.checkpoint.next_action, next);

  await session(directory, "writer", async (client) => {
    const { project: found, ...actual } = await call(client, "resume_project", { project });
    assert.equal(z.object({ id: z.string() }).parse(found).id, "fixture");
    assert.deepEqual(actual, resolved);
    const boundary = {
      project,
      summary: brief.parse(actual).apply[0].text + " bulletin drafted.",
      next_action: "Review the draft.",
      open_questions: "PDF edition?",
      automatic: "milestone",
    };
    await call(client, "checkpoint", { ...boundary, request_id: "S2" });
    const repeat = await call(client, "checkpoint", { ...boundary, request_id: "S3" });
    assert.equal(repeat.skipped, "unchanged");
  });

  const saved = await snapshot(directory);
  assert.equal(saved.sheets.find((s) => s.title === "Sessions")?.values.length, 3);
  await session(
    directory,
    "reviewer",
    async (client) => {
      const after = brief.parse(await call(client, "resume_project", { project: "id:fixture" }));
      assert.equal(after.checkpoint.id, "S2");
      assert.equal(after.checkpoint.text, "Thursday bulletin drafted.");
      assert.deepEqual(after.pending, current.pending);
      const history = await call(client, "recall", { project, id: "D1", include_history: true });
      const old = z.array(item.extend({ current: z.boolean(), replaced_by: z.string().array() }));
      assert.deepEqual(old.parse(history.records), [
        { id: "D1", text: "Tuesday", current: false, replaced_by: ["D2"] },
      ]);
    },
    "--read-only",
  );
  assert.deepEqual(await snapshot(directory), saved);
});

test("lost acknowledgement reconciles by ID and incomplete snapshots fail closed", async (t) => {
  const directory = await fixture(t);
  const decision = {
    project,
    kind: "decision",
    status: "accepted",
    text: "Saturday",
    source,
    request_id: "retry1",
  };
  await session(
    directory,
    "interrupted",
    async (client) => {
      await assert.rejects(call(client, "remember", decision), {
        code: ErrorCode.ConnectionClosed,
      });
    },
    "--cut-after-write",
  );

  await session(directory, "recovery", async (client) => {
    const response = await call(client, "recall", {
      project,
      id: decision.request_id,
      include_history: true,
    });
    const records = z.array(z.object({ id: z.string(), text: z.string() })).parse(response.records);
    assert.deepEqual(records, [{ id: "retry1", text: "Saturday" }]);
    assert.equal((await call(client, "remember", decision)).replayed, true);
    const saved = await snapshot(directory);
    assert.equal(saved.sheets.find((s) => s.title === "Decisions")?.values.length, 2);
    saved.sheets = saved.sheets.filter((s) => s.title !== "Constraints");
    await writeFile(file(directory), JSON.stringify(saved));
    const failure = CallToolResultSchema.parse(
      await client.callTool({ name: "resume_project", arguments: { project } }),
    );
    assert.equal(failure.isError, true);
    assert.equal(failure.structuredContent, undefined);
    assert.doesNotMatch(JSON.stringify(failure.content), /Saturday/);
  });
});
