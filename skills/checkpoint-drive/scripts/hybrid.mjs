#!/usr/bin/env node
// The host supplies verified matrices and applies any authorized writes through its own connector.
import { readFileSync } from "node:fs";
import { encodeLocal, encodeQuery } from "./encoder.mjs";
import {
  initializeHybridTabs,
  indexRequests,
  planHybridIndex,
  retrieveMemory,
  trimGridPadding,
} from "./resolve.mjs";

async function main({ sheets, tables, task, scope, offset, limit }) {
  const op = process.argv[2];
  if (op === "init") return initializeHybridTabs(sheets);
  if (!["index", "search"].includes(op)) throw new Error("Use init, index or search.");
  const snapshot = { ...tables, ...trimGridPadding(tables) };
  if (op === "index") {
    const plan = planHybridIndex(snapshot);
    const vectors = await encodeLocal(plan.pending.map((d) => d.text));
    if (plan.pending.length && !vectors)
      throw new Error(
        "Offline indexing requires a working local model. Check the installation or set CHECKPOINT_MODEL_DIR.",
      );
    const after = plan.finish(vectors ?? []);
    return { encoded: plan.pending.length, ...indexRequests(sheets, snapshot, after) };
  }
  if (typeof task !== "string" || !task.trim() || task.length > 500)
    throw new Error("Expected a task of 1–500 characters.");
  if (
    (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 50)) ||
    (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0))
  )
    throw new Error("Invalid pagination.");
  const queryVector =
    snapshot.Embeddings?.length > 1 ? await encodeQuery(task) : undefined;
  return retrieveMemory(snapshot, { task, scope, offset, limit, queryVector });
}

try {
  console.log(JSON.stringify(await main(JSON.parse(readFileSync(0, "utf8")))));
} catch (error) {
  console.error(error instanceof SyntaxError ? "Invalid input JSON." : error.message);
  process.exitCode = 1;
}
