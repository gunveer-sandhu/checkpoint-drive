# Save with the connected Drive and Sheets actions

Only write when authorized. Use the [native Drive guide](host-drive.md) for project selection, schema, scope, valid statuses and history. Keep one writer per project.

## New project only

1. Require a request to create a project memory and check for an existing match first. Stop if discovery was incomplete or ambiguous.
2. Create a **new** native Google spreadsheet named `PCK Memory — <project>` with the Drive connector in the intended private location. Respect a specified folder. Do not repurpose an existing document. Do not change sharing.
3. Verify the returned spreadsheet ID and blank default tab via metadata and cell reads. Use the actual tab ID. Initialize Decisions, Facts, Constraints, Tasks, Lessons, Sessions and Sources in one Sheets batch. Rename the blank tab to Decisions, add the other six with unique unused numeric IDs, freeze the top row and write the nine header strings from the guide on each tab. Use literal strings and wrap body text. When available, the bundled resolver's `initializeTabs(defaultSheetId)` returns the batch request object for a single blank tab.
4. Confirm the seven tab names and A1:I1 on each. Report the verified link or any partial initialization. Never retry creation blindly.

## Existing memory

Check current rows for equivalent content, schema, scope and conflicts. Inspect the target tab and verify plain-text cells with no conflicting formulas or validation. Use the exact tab ID from metadata. Generate a unique stable ID for the new row, such as a UUID. Preserve it for retry checks. Use one UTC ISO timestamp with Z. Write cells A through I in this order, using empty strings for unused fields.

| Column | Value |
| --- | --- |
| id | Unique project-wide ID, 1–100 ASCII letters, digits, dots, underscores or dashes, beginning with a letter or digit |
| created_at | Actual current UTC timestamp |
| scope | `project` by default or the precise work area, at most 100 characters |
| status | Valid status for this tab |
| text | Concise statement and relevant reasoning, up to 2,000 characters |
| source | Specific evidence, link or dated user direction, up to 800 characters. For an ordinary handoff, “Agent handoff” is sufficient. |
| supersedes | Current predecessor ID for a replacement, otherwise empty |
| next_action | Required for checkpoints, optional for tasks, up to 600 characters |
| open_questions | Unresolved questions for checkpoints only, up to 800 characters |

- **Remember** an explicit decision as accepted, an idea as proposed and an uncertain fact as unverified. Never infer acceptance from a suggestion. Include only necessary project information and omit credentials.
- **Replace** a current record by appending its complete successor in the same tab and scope. Keep the earlier row intact. Cite the change and its evidence. Retire a withdrawn record with the reason. Keep a proposed alternative separate until accepted.
- **Checkpoint** with status `checkpoint` on Sessions. Include confirmed progress, the next action, relevant IDs and outstanding questions. Do not use a handoff to replace a decision.

Use `batch_update_spreadsheet` with a single `appendCells` request on the selected tab. Supply nine cells as `userEnteredValue.stringValue` with text formatting and wrapping. Never update the old row or write a formula. After the append, read the target tab again. Compare all nine fields by ID, accounting for omitted trailing blanks. For a replacement, confirm the new row is the unique current successor. If a result is uncertain, search the target by the same ID before any retry. An identical record already present is a success. Stop on an ID collision or competing writes. Report only the confirmed result.

## Automatic checkpoints

At an authorized task boundary, compare the latest checkpoint in the exact same scope with the proposed handoff. Skip a duplicate even when the writer changed. Use `manual` for explicit saves only and `off` to disable automatic writes. A project policy can limit frequency. It cannot authorize access by itself. If the task is read-only, the target is ambiguous or another agent is the writer, do not append.

Save any changed decision or work record first. Once verified, append one Sessions row covering the group of changes, with their IDs, exact next action and genuinely open questions. Use an actual next step such as “Review the draft” or “Await user direction” if the work is complete. If a decision write succeeds but the handoff fails, preserve the decision and retry only the missing handoff after reconciliation. Do not convert an uncertain outcome into a claim of success.

The optional [helper](../scripts/resolve.mjs) exposes `planCheckpoint(previous, next, options)`. Use null for no previous handoff. Both handoffs contain `scope`, `text`, `next_action` and `open_questions` (empty string if none). Pass a host-determined `mode` (auto, manual or off), boolean `writer` and `canWrite`, and `event` (decision, milestone, blocked, handoff, interruption, read or unchanged). It returns an action of append or skip and a reason. The helper never performs a write.
