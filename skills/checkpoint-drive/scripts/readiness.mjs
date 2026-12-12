#!/usr/bin/env node
// Summarize a verified snapshot without printing any records, paths or identifiers.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { probeEncoder } from "./encoder.mjs";
import { inspectRetrieval, trimGridPadding } from "./resolve.mjs";

function vectorStatus({ layout, vectors }, model) {
  if (layout === "unknown") return "unknown";
  if (layout !== "hybrid") return "off";
  if (!vectors.eligible) return "no-records";
  if (!vectors.current) return "needs-index";
  if (model.status !== "ready") return "model-unavailable";
  return vectors.current === vectors.eligible ? "ready" : "partial";
}

// Only the linked helper supplies a cache summary. No cache lookup by name.
export async function projectReadiness(tables, link) {
  const snapshot = tables
    ? inspectRetrieval({ ...tables, ...trimGridPadding(tables) })
    : { layout: "unknown", graphLinks: null, vectors: null };
  const model = await probeEncoder();
  const state = link === null ? "unlinked" : "unknown";
  return {
    ...snapshot,
    model,
    vectorSearch: vectorStatus(snapshot, model),
    cache: link?.cache ?? state,
    sync: link?.status ?? state,
    pending: link?.pending ?? null,
    offline: link?.offline ?? null,
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const { tables, sync } = JSON.parse(readFileSync(0, "utf8"));
    if (!tables || (sync !== undefined && sync !== null)) throw new Error();
    console.log(JSON.stringify(await projectReadiness(tables, sync)));
  } catch {
    console.error(
      "Provide a verified active snapshot with all seven core tabs. For a linked project use sync-cli.mjs readiness.",
    );
    process.exitCode = 1;
  }
}
