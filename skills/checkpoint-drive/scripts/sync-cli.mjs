#!/usr/bin/env node
// Side-effect boundary for agents which only have individual connector actions.
// No Google credentials, network calls or remote write actions in this CLI.
import { readFileSync } from "node:fs";
import { localStep } from "./sync.mjs";
const [operation, role, ...rest] = process.argv.slice(2);
try {
  if (
    !["status", "readiness", "observe", "stage", "resume", "recall", "pending", "discard"].includes(
      operation,
    ) ||
    (role && role !== "--writer") ||
    rest.length
  )
    throw new Error("Expected a supported sync operation and optional --writer.");
  const {
    CHECKPOINT_CACHE_DIR: directory,
    CHECKPOINT_ACCOUNT: account,
    CHECKPOINT_FILE_ID: fileId,
    CHECKPOINT_CACHE_MAX_BYTES: budget,
  } = process.env;
  const input =
    ["status", "readiness", "pending"].includes(operation)
      ? {}
      : JSON.parse(readFileSync(0, "utf8"));
  console.log(
    JSON.stringify(
      await localStep(
        {
          directory,
          account,
          fileId,
          readOnly: role !== "--writer",
          ...(budget === undefined ? {} : { maxBytes: Number(budget) }),
        },
        operation,
        input,
      ),
    ),
  );
} catch (error) {
  if (operation === "readiness")
    console.error("Could not inspect the linked cache. Verify the binding and preserve pending edits.");
  else console.error(error instanceof SyntaxError ? "Invalid JSON input." : error.message);
  process.exitCode = 1;
}
