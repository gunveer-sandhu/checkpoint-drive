import test from "node:test";
import assert from "node:assert/strict";
import { Memory } from "../src/memory.js";
import { boundaries, planCheckpoint } from "../src/checkpoint.js";
import { DemoStore } from "../src/demo.js";

const handoff = {
  scope: "project",
  text: "Reviewed D-3",
  next_action: "Draft a note",
  open_questions: "",
};
const settings = { event: "milestone", mode: "auto", writer: true, canWrite: true } as const;

test("automatic planning requires a meaningful event, authorized writer and enabled policy", () => {
  for (const event of boundaries)
    assert.equal(planCheckpoint(null, handoff, { ...settings, event }).action, "append");
  for (const option of [
    { mode: "manual" },
    { mode: "off" },
    { canWrite: false },
    { writer: false },
    { event: "read" },
    { event: "unchanged" },
  ] as const)
    assert.equal(planCheckpoint(null, handoff, { ...settings, ...option }).action, "skip");
  assert.throws(
    () => planCheckpoint(null, { ...handoff, next_action: "" }, settings),
    /next_action/,
  );
});

test("unchanged automatic handoffs across independent writers do not accumulate", async () => {
  const store = new DemoStore();
  const project = await store.createProject("Spruce");
  const input = {
    project: project.name,
    automatic: "milestone",
    summary: handoff.text,
    next_action: handoff.next_action,
    request_id: "s1",
  };
  await new Memory(store).run("checkpoint", input);
  const skip = await new Memory(store).run("checkpoint", {
    ...input,
    request_id: "s2",
    source: "New agent",
  });
  assert.ok("skipped" in skip && skip.skipped === "unchanged" && skip.record.id === "s1");
  assert.equal((await store.read(project)).length, 1);
  await new Memory(store).run("checkpoint", { ...input, request_id: "s3", scope: "forecast" });
  await new Memory(store).run("checkpoint", {
    ...input,
    request_id: "s4",
    open_questions: "Review?",
  });
  await new Memory(store).run("checkpoint", {
    ...input,
    request_id: "s5",
    next_action: "Review the note",
  });
  const manual = {
    ...input,
    request_id: "s6",
    automatic: undefined,
    next_action: "Review the note",
  };
  await new Memory(store).run("checkpoint", manual);
  await new Memory(store).run("checkpoint", manual);
  assert.deepEqual(
    (await store.read(project)).map((r) => r.id),
    ["s1", "s3", "s4", "s5", "s6"],
  );
  await assert.rejects(
    new Memory(store).run("checkpoint", { ...input, automatic: "read" }),
    /automatic/,
  );
  await assert.rejects(
    new Memory(store).run("checkpoint", { ...input, summary: "changed" }),
    /different content/,
  );
});
