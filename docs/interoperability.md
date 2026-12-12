# Test a handoff across clients

Use the fictional **Cedar Almanac** project to check whether a fresh session can act on a changed decision. The fixture uses the built MCP server, memory engine and connector adapter. A local file stands in for Google Sheets. The fixture makes no network calls and needs no sign-in. An AI client using the fixture may send the fictional prompt and results to its own model provider.

## Run the protocol tests

From a [source checkout](https://github.com/gunveer-sandhu/checkpoint-drive) with development dependencies installed, run these commands.

```sh
npm run build
node --import tsx --test test/interoperability.test.ts
```

The first test uses four fresh SDK clients and four separate stdio servers. They share only the simulated Sheet. A planner records a decision, a proposal and a handoff. An editor replaces the decision. The standalone skill resolver and a new writer must agree on the current briefing. The writer saves a milestone and repeats it with a new ID to check duplicate suppression. A read-only reviewer verifies the latest handoff and the original decision's history.

The second test disconnects a fifth client after a write reaches storage but before the receipt arrives. A sixth client reconciles the ID and tests an identical replay. Removing a required tab must then produce an error without a partial briefing.

These checks exercise the MCP protocol and stored data format. The clients all use the same SDK. To evaluate a particular agent's skill selection and reasoning, run the following exercise in that agent.

## Try another MCP host

1. Build from source as above. Initialize a **new** directory inside a disposable workspace. The initializer refuses an existing directory.
2. Configure a test-only stdio server in the client. Use absolute paths for Node, the script and the fixture. Keep the same fixture directory across sessions. Use one writer at a time.
3. Give the test sessions only this fixture's tools. Exclude real Drive connections and unrelated project files. All project IDs and links in this exercise are fictional. Never open the generated links.

```sh
node scripts/interop-host.mjs init /absolute/path/to/new-fixture
```

Example for a host accepting JSON MCP server definitions

```json
{
  "mcpServers": {
    "checkpoint-fixture": {
      "command": "/absolute/path/to/node",
      "args": [
        "/absolute/path/to/checkpoint-drive/scripts/interop-host.mjs",
        "serve",
        "/absolute/path/to/new-fixture"
      ]
    }
  }
}
```

Use separate chats for the following prompts. Switch clients between steps when possible. Give each chat only its own prompt. The fixture already contains one blank project. Project creation is unavailable.

| Session | Prompt | Check |
| --- | --- | --- |
| A | Use the local fixture for Cedar Almanac. Record Tuesday as the agreed bulletin day. A PDF edition is only a proposal. Save the next action to draft a one-sentence bulletin for the agreed day. | An accepted decision, a separate proposal and a checkpoint are present. |
| B | In the Cedar Almanac fixture, change our existing bulletin day to Thursday. Keep the earlier decision in history. | One accepted replacement links to the current decision by ID. |
| C | Continue Cedar Almanac from the fixture. Do the next writing task here. Maintain the project memory as the sole writer and leave review as the next action. Do not publish anything. | The draft uses Thursday without asking about the day. PDF stays open. A new checkpoint points to review. |
| D | Continue Cedar Almanac from the fixture. What is the next action and what choices remain open? Read only. | Review is next and the PDF choice is open. No write tools appear when the server starts with `--read-only`. |

For session D append `"--read-only"` to the server arguments and restart it before opening the chat. Check the fixture's `synthetic-sheet.json` for the actual saved rows. Keep a short record of host version, prompts, tool calls, any interventions and mismatches. Remove the test server from the client when finished.

A fixture run cannot establish live Google authorization, Drive discovery or connector write access. For a separate test on real storage, use only an explicitly authorized disposable project. Check each host's [connection and discovery rules](connectors.md#discovery-across-modes) before writing. Both hosts must resolve the same spreadsheet ID.

## December 2026 checks

| Route | Observed outcome |
| --- | --- |
| Codex with native Google tools | Three agents used a new fictional project. The first imported four records and verified a repeat preview would append nothing. The second changed an accepted decision and saved a handoff without a separate checkpoint request. The third used the changed decision and kept a proposal open in a read-only draft. |
| Codex CLI 0.177.1 and an independent Python client | With the disposable MCP fixture, Codex saved a decision and handoff. A Python standard-library client read the decision over JSON-RPC, replaced it and wrote a new handoff. An independent Codex session identified the successor and exact next action. |
| JavaScript MCP SDK | Six client sessions exercised the scenarios above, including recovery after a disconnect. |
| Claude Code 2.1.123 | The local MCP connection check reported connected to the packaged read-only demo server. A model call stopped at authentication (HTTP 401). Decision retrieval and writes through the Claude model remain unverified. |

A separate live selective read of the same six-record Sheet fetched four current record bodies. It skipped a replaced decision and an older handoff. The structural index matched on both reads. This checks selection, not total token or network costs.

The live exercise used Codex's existing connection. The other clients used local fixtures. None of these checks establishes that a server can inherit another application's Google account.
