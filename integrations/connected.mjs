import { Memory } from "../dist/memory.js";
import { ConnectorStore } from "../dist/connector-store.js";
import { readTools } from "../dist/tools.js";
import { agentDrive } from "./agent-drive.mjs";
import { createDriveRelay } from "./drive-relay.mjs";

/**
 * For Node hosts that can bind authenticated connector actions directly.
 * Keep one instance per host session, so mutations run through a single queue.
 */
export function connectedDrive(actions, { folderId, readOnly = true } = {}) {
  const relay = createDriveRelay(agentDrive(actions), { folderId, readOnly });
  const store = new ConnectorStore((method, args) => relay({ method, args }), folderId, true);
  const memory = new Memory(store);
  return {
    async run(tool, args = {}) {
      if (readOnly && !readTools.has(tool)) throw new Error("Write blocked by read-only mode.");
      return memory.run(tool, args);
    },
  };
}
