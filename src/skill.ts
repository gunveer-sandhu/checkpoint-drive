import { inspect } from "./history.js";
import { briefing, search } from "./brief.js";
import { readTables } from "./tables.js";
import type { Args } from "./tools.js";
export { resumeIndexRanges, planResume } from "./selection.js";
export { planMigration } from "./migration.js";
export { trimGridPadding } from "./tables.js";
export { planCheckpoint } from "./checkpoint.js";
export { initializeTabs } from "./layout.js";

// The skill is also distributed on its own. Keep this entry point pure so any
// host can supply authorized sheet values without installing a package.
type Tables = Record<string, string[][]>;
export function resolveMemory(tabs: Tables, options: Omit<Args<"resume_project">, "project"> = {}) {
  return briefing(inspect(readTables(tabs)), { project: "", ...options });
}
export function recallMemory(tabs: Tables, options: Omit<Args<"recall">, "project"> = {}) {
  return search(inspect(readTables(tabs)), { project: "", ...options });
}
export {
  hybridBriefing,
  inspectRetrieval,
  retrieveMemory,
  planHybridIndex,
  MODEL_ID,
  HYBRID_HEADERS,
} from "./hybrid.js";
export { initializeHybridTabs, indexRequests } from "./hybrid-layout.js";
// Reuse the exact same validation and column order in the optional local sync helper.
export { COLUMNS, TABS } from "./store.js";
export { normalize, inspect } from "./history.js";
export { readTables } from "./tables.js";
export { graphContext } from "./graph.js";
