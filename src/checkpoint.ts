import { normalize } from "./history.js";
import type { Row } from "./store.js";

// A boundary is reported by the host while it still has the task context.
// No filesystem hooks, timers, implicit write permissions or chat transcripts.
export const boundaries = ["decision", "milestone", "blocked", "handoff", "interruption"] as const;
type Boundary = (typeof boundaries)[number];
type Handoff = Pick<Row, "text" | "scope" | "next_action" | "open_questions">;
export function planCheckpoint(
  previous: Handoff | null,
  next: Handoff,
  options: {
    event: Boundary | "read" | "unchanged";
    canWrite: boolean;
    writer: boolean;
    mode: "auto" | "manual" | "off";
  },
) {
  if (options.mode !== "auto" || options.canWrite !== true || options.writer !== true)
    return { action: "skip", reason: "not-enabled" } as const;
  if (!boundaries.some((event) => event === options.event))
    return { action: "skip", reason: "no-boundary" } as const;
  const fields = { scope: 100, text: 2000, next_action: 600, open_questions: 800 };
  for (const [key, max] of Object.entries(fields)) {
    const value = next[key as keyof Handoff];
    if (
      typeof value !== "string" ||
      value.length > max ||
      value !== value.trim() ||
      (!value && key !== "open_questions") ||
      /[\x00-\x08\x0b-\x1f\x7f]/.test(value)
    )
      throw new Error("Invalid checkpoint field: " + key);
  }
  if (
    previous &&
    normalize(previous.scope) === normalize(next.scope) &&
    previous.text === next.text &&
    previous.next_action === next.next_action &&
    previous.open_questions === next.open_questions
  )
    return { action: "skip", reason: "unchanged" } as const;
  return { action: "append", reason: options.event } as const;
}
