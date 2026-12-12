import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { ConnectorStore } from "./connector-store.js";
import { Memory } from "./memory.js";
import { serve, version } from "./server.js";
import { readTools, schemas, type Tool } from "./tools.js";

// One outstanding host operation. Never echo an untrusted reply or a connector's error body.
function relay() {
  const lines = createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity });
  let id = 0;
  let closed = false;
  let failure: Error | undefined;
  let pending: { resolve(value: unknown): void; reject(error: Error): void } | undefined;
  const fail = (message: string) => {
    failure ??= new Error(message);
    pending?.reject(failure);
    pending = undefined;
  };
  lines.on("error", () => fail("Could not read the connector response."));
  lines.on("close", () => {
    closed = true;
    if (pending) fail("Connector input closed before the response.");
  });
  lines.on("line", (line) => {
    if (!pending) return fail("Unsolicited connector response.");
    let reply;
    try {
      reply = JSON.parse(line);
    } catch {
      return fail("Invalid connector JSON.");
    }
    if (reply?.id !== id) return fail("Mismatched connector response ID.");
    if (Object.keys(reply).length !== 2) return fail("Invalid connector response.");
    if (typeof reply.error === "string") return fail("The host connector reported an error.");
    if (!Object.hasOwn(reply, "result")) return fail("Missing connector result.");
    pending.resolve(reply.result);
    pending = undefined;
  });
  const call = async (method: string, args: Record<string, unknown>) => {
    if (failure) throw failure;
    if (closed || pending) throw new Error("Connector input unavailable.");
    return new Promise<unknown>((resolve, reject) => {
      pending = { resolve, reject };
      console.log(JSON.stringify({ type: "request", id: ++id, method, args }));
    });
  };
  return {
    call,
    close: () => lines.close(),
    check() {
      if (failure) throw failure;
    },
  };
}

/** Run the same MCP operation as stdio mode, relaying only storage calls to the host. */
export async function bridge(
  tool: Tool,
  input: unknown,
  folderId: string | undefined,
  readOnly: boolean,
) {
  if (readOnly && !readTools.has(tool)) throw new Error("Write blocked by --read-only.");
  const args = schemas[tool].safeParse(input);
  if (!args.success) throw new Error("Invalid bridge tool arguments.");
  const client = new Client({ name: "checkpoint-drive-bridge", version });
  const [local, server] = InMemoryTransport.createLinkedPair();
  // Disable terminal echo and canonical input limits for multi-kilobyte sheet reads.
  const changeMode = process.stdin.isTTY && !process.stdin.isRaw;
  if (changeMode) process.stdin.setRawMode(true);
  const host = relay();
  try {
    const store = new ConnectorStore(host.call, folderId);
    await serve(new Memory(store), readOnly, false, server);
    await client.connect(local);
    const response = CallToolResultSchema.parse(
      await client.callTool({ name: tool, arguments: args.data }, undefined, { timeout: 30 * 60_000 }),
    );
    if (response.isError || !response.structuredContent) {
      const block = response.content[0];
      throw new Error(block?.type === "text" ? block.text : "Bridge tool failed.");
    }
    host.check();
    console.log(JSON.stringify({ type: "result", result: response.structuredContent }));
  } finally {
    host.close();
    if (changeMode) process.stdin.setRawMode(false);
    await client.close();
  }
}
