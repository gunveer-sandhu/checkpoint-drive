#!/usr/bin/env node
import { parseArgs } from "node:util";
import { bridge } from "./bridge.js";
import { login, tokenProvider } from "./auth.js";
import { demoStore } from "./demo.js";
import { GoogleStore } from "./google-store.js";
import { Memory } from "./memory.js";
import { serve, version } from "./server.js";
import { descriptions, readTools, schemas, type Tool } from "./tools.js";

const help = `Checkpoint Drive ${version}
  checkpoint-drive auth <desktop-client.json>
  checkpoint-drive [--demo] [--read-only] serve
  checkpoint-drive [--read-only] [--folder ID] bridge <tool> [JSON]
  checkpoint-drive [--demo] [--read-only] <tool> ['<JSON>' | -]
  checkpoint-drive --demo resume_project '{"project":"Project Atlas"}'

bridge uses a host relay over newline-delimited JSON on stdin/stdout. See docs/connectors.md.
--demo uses an ephemeral fictional project. Each process starts fresh.
--read-only restricts this invocation to discovery, resume and recall.
Supply - to read JSON from stdin instead of shell arguments.

${Object.entries(descriptions)
  .map(([name, desc]) => name + "  " + desc)
  .join("\n")}`;

async function input(raw: string | undefined) {
  if (raw === "-") {
    raw = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
      raw += chunk;
      if (raw.length > 100_000) throw new Error("Input too long.");
    }
  }
  try {
    return JSON.parse(raw ?? "{}") as unknown;
  } catch {
    throw new Error("Invalid JSON. See checkpoint-drive --help.");
  }
}

async function main() {
  const { values: opts, positionals } = parseArgs({
    options: {
      demo: { type: "boolean" },
      folder: { type: "string" },
      "read-only": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
    allowPositionals: true,
  });
  const [command, arg] = positionals;
  if (opts.version) return console.log(version);
  if (opts.help || !command) return console.log(help);
  if (command === "bridge") {
    const payload = positionals[2];
    if (opts.demo || !arg || !Object.hasOwn(schemas, arg) || positionals.length > 3 || payload === "-")
      throw new Error("Use bridge <tool> [JSON]. Standard input is reserved for connector responses.");
    if (opts.folder !== undefined && !/^[a-zA-Z0-9_-]{1,200}$/.test(opts.folder))
      throw new Error("Provide one Drive folder ID.");
    return bridge(arg as Tool, await input(payload), opts.folder, Boolean(opts["read-only"]));
  }
  if (opts.folder !== undefined) throw new Error("--folder is only valid with bridge.");
  if (positionals.length > 2) throw new Error("Too many arguments. Supply one JSON object.");
  if (command === "auth") {
    if (!arg || opts.demo || opts["read-only"])
      throw new Error("Use checkpoint-drive auth <desktop-client.json> without flags.");
    return login(arg);
  }
  const memory = new Memory(opts.demo ? await demoStore() : new GoogleStore(tokenProvider()));
  if (command === "serve") {
    if (arg !== undefined) throw new Error("Unexpected argument to serve.");
    return serve(memory, Boolean(opts["read-only"]), Boolean(opts.demo));
  }
  if (!Object.hasOwn(schemas, command)) throw new Error("Unknown command. Use checkpoint-drive --help.");
  const tool = command as Tool;
  if (opts["read-only"] && !readTools.has(tool)) throw new Error("Write blocked by --read-only.");
  console.log(JSON.stringify(await memory.run(tool, await input(arg)), null, 2));
}
main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "Unexpected error.");
  process.exitCode = 1;
});
