import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const env = { HOME: cli, USERPROFILE: cli, CHECKPOINT_DRIVE_HOME: cli };
const file = {
  id: "fake1",
  name: "PCK Memory — Atlas",
  url: "https://docs.google.com/spreadsheets/d/fake1/edit",
};
const reply = JSON.stringify({ id: 1, result: { files: [file], complete: true } }) + "\n";

async function relay(answer: string, args = ["bridge", "list_projects", "{}"]) {
  const child = spawn(process.execPath, [cli, ...args], { env, timeout: 30_000 });
  const done = once(child, "close");
  const output: string[] = [];
  let error = "";
  child.stderr.setEncoding("utf8").on("data", (text) => (error += text));
  const lines = createInterface({ input: child.stdout });
  for await (const line of lines) {
    output.push(line);
    if (output.length === 1) child.stdin.end(answer);
  }
  const [code] = await done;
  return { code, output, error };
}

test("bridge routes one tool through MCP and accepts a large piped reply without echo", async () => {
  const { code, output, error } = await relay(" ".repeat(16_384) + reply);
  assert.equal(code, 0, error);
  assert.equal(output.length, 2);
  const request = JSON.parse(output[0]);
  assert.equal(request.type, "request");
  assert.equal(request.id, 1);
  assert.equal(request.method, "search");
  assert.equal(typeof request.args, "object");
  const result = JSON.parse(output[1]);
  assert.equal(result.type, "result");
  assert.deepEqual(result.result.projects, [{ ...file, name: "Atlas" }]);
});

test("read-only bridge rejects writes before any connector request", async () => {
  const { code, output, error } = await relay("", [
    "--read-only",
    "bridge",
    "create_project",
    '{"name":"New"}',
  ]);
  assert.equal(code, 1);
  assert.deepEqual(output, []);
  assert.match(error, /read-only/);
});

test("bridge rejects malformed, mismatched, extra, failed or missing replies without echo", async () => {
  for (const response of [
    "invalid-private-value\n",
    '{"id":2,"result":"private-value"}\n',
    reply + '{"id":2,"result":"private-value"}\n',
    '{"id":1,"error":"private-value"}\n',
    '{"id":1,"error":"private-value","result":{}}\n',
    "",
  ]) {
    const { code, output, error } = await relay(response);
    assert.equal(code, 1);
    assert.equal(output.length, 1);
    assert.equal(JSON.parse(output[0]).type, "request");
    assert.doesNotMatch(error + output[0], /private-value/);
  }
});
