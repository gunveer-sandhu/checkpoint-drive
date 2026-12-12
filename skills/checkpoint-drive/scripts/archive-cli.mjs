#!/usr/bin/env node
// No credentials or network. The host validates the origin of both snapshots.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { planArchive, mergeArchive } from "./archive.mjs";
import { recallMemory } from "./resolve.mjs";

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
try {
  const [operation, ...extra] = process.argv.slice(2);
  if (extra.length) throw new Error("Expected one archive operation.");
  const input = JSON.parse(readFileSync(0, "utf8"));
  const { tables, archive, query = {}, sheets } = input;
  let result;
  if (operation === "recall") {
    result = recallMemory(mergeArchive(tables, archive), { ...query, include_history: true });
  } else if (operation === "plan") {
    const { moved, remaining, requests, active, archived } = planArchive(input);
    result = {
      moved,
      remaining,
      requests,
      before: digest([sheets, tables, archive]),
      after: digest([active, archived]),
    };
  } else if (operation === "verify") {
    mergeArchive(tables, archive);
    if (!archive || digest([tables.Sessions, archive]) !== input.after)
      throw new Error("Archive readback differs from the plan. Inspect both tabs.");
    result = { verified: true };
  } else throw new Error("Expected plan, recall or verify.");
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(error instanceof SyntaxError ? "Invalid archive input." : error.message);
  process.exitCode = 1;
}
