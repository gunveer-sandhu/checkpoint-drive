// Source-checkout fixture only. Exercise the built MCP server without any
// Google client, credentials or network calls. Use one writer at a time.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ConnectorStore } from "../dist/connector-store.js";
import { Memory } from "../dist/memory.js";
import { serve } from "../dist/server.js";
import { COLUMNS, TABS } from "../dist/store.js";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { "read-only": { type: "boolean" }, "cut-after-write": { type: "boolean" } },
});
const [command, directory] = positionals;
if (positionals.length !== 2 || !directory || !["init", "serve"].includes(command)) {
  throw new Error("Usage: interop-host.mjs init <new-directory> | serve <directory> [--read-only]");
}

const path = join(directory, "synthetic-sheet.json");
const file = { id: "fixture", name: "PCK Memory — Cedar Almanac", url: "demo://fixture" };
const format = "checkpoint-drive-interop-v1";
const titles = Object.values(TABS);

if (command === "init") {
  // Never initialize in an existing directory or reuse a previous test's data.
  await mkdir(directory, { mode: 0o700 });
  const sheets = titles.map((title, id) => ({ title, id, values: [COLUMNS] }));
  await writeFile(path, JSON.stringify({ format, sheets }), { mode: 0o600, flag: "wx" });
} else {
  const readOnly = Boolean(values["read-only"]);
  const dispatch = async (method, args) => {
    if (method === "search") {
      assert.equal(args.prefix, "PCK Memory — ");
      return { files: [file], complete: true };
    }
    if (method === "create") throw new Error("Only Cedar Almanac exists in this test fixture.");
    assert.equal(args.id, file.id);
    const saved = JSON.parse(await readFile(path, "utf8"));
    assert.equal(saved.format, format, "Expected a disposable interoperability fixture.");
    if (method === "read") {
      assert.deepEqual(args.tabs, titles);
      return { sheets: saved.sheets, complete: true };
    }
    assert.equal(method, "batch");
    assert.equal(readOnly, false);
    assert.equal(args.requests.length, 1);
    const { appendCells } = args.requests[0];
    const sheet = saved.sheets.find((tab) => tab.id === appendCells.sheetId);
    assert.ok(sheet);
    assert.equal(appendCells.rows.length, 1);
    const cells = appendCells.rows[0].values.map(({ userEnteredValue }) => {
      assert.equal(typeof userEnteredValue.stringValue, "string");
      return userEnteredValue.stringValue;
    });
    assert.equal(cells.length, COLUMNS.length);
    sheet.values.push(cells);
    await writeFile(path, JSON.stringify(saved));
    // Terminate after persistence and before acknowledgement for recovery tests.
    if (values["cut-after-write"]) process.exit(0);
    return { ok: true };
  };
  await serve(new Memory(new ConnectorStore(dispatch)), readOnly, true);
}
