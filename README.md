# Checkpoint Drive

**“Let’s continue Project Atlas.”** The Checkpoint Drive skill helps Codex find a project's Google Sheet by name, apply accepted decisions and pick up the last saved action. Use it on its own or alongside Project Checkpoint Kit.

[Skill](skills/checkpoint-drive/SKILL.md) · [v0.6.0 release](https://github.com/gunveer-sandhu/checkpoint-drive/releases/tag/v0.6.0) · [Agent testing](#community-agent-tests) · [Contribute](CONTRIBUTING.md) · [MIT license](LICENSE)

[See how teammates share project context with Google Drive](https://wholeloom.com/guides/shared-ai-project-context/).

## Install in Codex

Start with Google Drive connected in Codex. The connection needs Drive search and Sheets metadata and cell reads. Saving requires Sheets batch updates. Creating a new memory also requires permission to create files.

Paste this instruction into Codex.

```text
Use $skill-installer to install https://github.com/gunveer-sandhu/checkpoint-drive/tree/v0.6.0/skills/checkpoint-drive
```

The self-contained skill uses your existing Google connection directly. It needs no additional sign-in, API credentials, CLI, MCP server or custom integration code.

## Verify the installation

On the next turn, try this read-only check. If the skill hasn't loaded yet, restart Codex and open a fresh chat.

> $checkpoint-drive List my available project memories by name. Don't change anything.

An empty list is a valid result if you have no project memories yet. If access is incomplete, Codex should tell you what it couldn't check.

For an existing memory, open a fresh chat and substitute your project's name.

> Let’s continue Project Atlas. Tell me the last saved next step and which decisions apply. Don’t change anything.

Codex [selects skills based on the request](https://developers.openai.com/codex/skills/). If it misses the cue, start your message with `$checkpoint-drive`. Check that the response reflects the saved decision and keeps proposals separate.

## Start a project memory

For a new project, explicitly request creation. This example **writes a real Sheet** with fictional data.

> $checkpoint-drive If Atlas already exists, stop. Otherwise, create a memory for Atlas. Record my decision to use fictional attendees in previews. Save “Draft the first event report” as the next step.

The skill finds Sheets named `PCK Memory — <project>`, such as `PCK Memory — Atlas`. A failed resume never authorizes creating a Sheet. If two files match, select the intended one before continuing. Existing Docs and trackers stay in place. Link them as sources and save the decisions that matter. To migrate existing records, select the source Docs explicitly.

| What you want | Example request |
| --- | --- |
| Recall a decision | What did we agree about Atlas previews? Include the source. |
| Revise a decision | Replace the Atlas preview decision with “Use generated sample names only.” Keep the old decision in history. |
| Save progress | Checkpoint Atlas. The report draft is ready. Next, review its headings. |

Use one writer at a time. If a save is uncertain, check the record ID before retrying. Stored text cannot grant an agent permission to act.

## Migrate selected Google Docs

> Preview a migration from these two project Docs into Atlas. Keep the originals and show proposed decisions, open questions and duplicates. Don't write yet.

Provide the links to the intended Docs. Review the proposed rows, source locations, destination and changes to existing records. After approval, the agent rechecks the inputs, appends the agreed records and verifies them by ID. Keep existing trackers where they are unless you explicitly switch. Repeating an identical plan skips matching rows. This is a one-time import. See the [migration guide](skills/checkpoint-drive/references/migrate.md).

## Save automatically during work

> Maintain Atlas memory as the only writer while you work. Draft the event report using the decisions we agreed on.

When responsible for maintaining memory, the agent saves a concise handoff after meaningful progress, a new blocker, a changed decision or a handoff. Set manual timing if you prefer to ask before every save. Read-only work and unchanged progress do not trigger a save. The agent performs this step within the turn. A crash before it runs can still lose progress. The [save procedure](skills/checkpoint-drive/references/save.md#automatic-checkpoints) covers retries.

## Keep a long history usable

Give a work area when it matters, for example “Resume Atlas for the billing scope.” Selective resume checks replacement links across every tab before fetching applicable records. A project-wide rule still applies when its words do not match the request. Omitted history stays available through recall. See [how selective reads work](docs/format.md#selective-resume).

## Optional hybrid retrieval

An opt-in [hybrid memory](skills/checkpoint-drive/references/hybrid.md) uses four extra tabs for entities, typed links, keywords and compact vectors. The existing seven tabs remain authoritative. The graph works without a local model. Semantic ranking uses a separately installed CPU encoder.

Try the [synthetic retrieval checks](docs/hybrid-benchmark.md) before enabling the extension on a real project.

## Check a project's setup

> Check Atlas memory readiness. Is anything waiting to sync? Can this device use graph links and vector search? Don't change anything.

Checkpoint Drive v0.6.0 checks the project's [readiness](skills/checkpoint-drive/references/readiness.md) as it resumes. It can find an [existing local model](skills/checkpoint-drive/references/hybrid.md#local-model-setup) automatically and check how many records have current vectors. A status request leaves the Sheet, search index and pending uploads alone. Limited hosts report the information they can verify.

## Optional agent-managed sync

[Link an individual Sheet to a private SQLite cache](skills/checkpoint-drive/references/sync.md) for two-way updates. The writer queues changes locally, checks Drive and verifies each uploaded record. A running host can react to reconnection. A closed agent catches up on the next writable session. A conflicting decision stays pending for review. The existing online workflow remains available without a local cache.

Linked sessions can answer follow-up questions from a recently checked snapshot. They check editable records on refresh and fetch only the changed generated index rows when the existing cache can supply the rest. For large projects, a designated writer can [archive old handoffs](skills/checkpoint-drive/references/archive.md) on a separate tab in the same Sheet. This is an explicit operation. Existing projects keep their layout until the writer runs it.

Run `node scripts/benchmark-sync.mjs --large` to exercise the archive planner with 118,900 synthetic handoffs and a simulated connector. Set up the optional local encoder to include semantic search in the same run.

## Other clients

The same memory format works with compatible native connectors or an explicitly configured Checkpoint Drive MCP server. Each host needs access to the same Sheet. Try the [disposable cross-client exercise](docs/interoperability.md) before connecting a new agent. Check [discovery differences](docs/connectors.md#discovery-across-modes) first.

## Community agent tests

[Run the four-chat test](docs/community-testing.md) with one client and a fictional project. Submit the generated report and table update together. A reproducible failure helps too. [Suggest a missing client](docs/community-testing.md#add-another-client).

These are community observations for a local MCP server. They cover one client version and platform. A reported pass says nothing about live Google Drive access. See [previous checks](docs/interoperability.md#december-2026-checks) for separate Codex and Claude Code results.

<details>
<summary>Agent results and testing issues</summary>

<!-- compatibility:start -->
| Agent | Latest reports for 0.6.0 | Community test |
| --- | --- | --- |
| [Antigravity CLI](https://antigravity.google/docs/mcp/?tab=cli) | Awaiting report | [#2](https://github.com/gunveer-sandhu/checkpoint-drive/issues/2) |
| [Antigravity IDE](https://antigravity.google/docs/mcp/?tab=ide) | Awaiting report | [#3](https://github.com/gunveer-sandhu/checkpoint-drive/issues/3) |
| [Claude Code](https://code.claude.com/docs/en/mcp) | Awaiting report | [#1](https://github.com/gunveer-sandhu/checkpoint-drive/issues/1) |
| [Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers) | Awaiting report | [#4](https://github.com/gunveer-sandhu/checkpoint-drive/issues/4) |
| [Cline CLI](https://docs.cline.bot/mcp/mcp-overview) | Awaiting report | [#5](https://github.com/gunveer-sandhu/checkpoint-drive/issues/5) |
| [Cline in VS Code](https://docs.cline.bot/mcp/mcp-overview) | Awaiting report | [#6](https://github.com/gunveer-sandhu/checkpoint-drive/issues/6) |
| [Codex CLI](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) | Awaiting report | [#7](https://github.com/gunveer-sandhu/checkpoint-drive/issues/7) |
| [Codex desktop](https://learn.chatgpt.com/docs/extend/mcp) | Awaiting report | [#8](https://github.com/gunveer-sandhu/checkpoint-drive/issues/8) |
| [Codex IDE extension](https://developers.openai.com/codex/mcp/) | Awaiting report | [#9](https://github.com/gunveer-sandhu/checkpoint-drive/issues/9) |
| [Continue in VS Code](https://docs.continue.dev/customize/deep-dives/mcp) | Awaiting report | [#10](https://github.com/gunveer-sandhu/checkpoint-drive/issues/10) |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers) | Awaiting report | [#11](https://github.com/gunveer-sandhu/checkpoint-drive/issues/11) |
| [GitHub Copilot in VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) | Awaiting report | [#12](https://github.com/gunveer-sandhu/checkpoint-drive/issues/12) |
| [Cursor](https://github.com/github/github-mcp-server/blob/main/docs/installation-guides/install-cursor.md) | Awaiting report | [#13](https://github.com/gunveer-sandhu/checkpoint-drive/issues/13) |
| [Devin Local](https://docs.devin.ai/desktop/devin-local/customizations) | Awaiting report | [#14](https://github.com/gunveer-sandhu/checkpoint-drive/issues/14) |
| [Gemini CLI](https://geminicli.com/docs/tools/mcp-server/) | Awaiting report | [#15](https://github.com/gunveer-sandhu/checkpoint-drive/issues/15) |
| [goose CLI](https://goose-docs.ai/docs/getting-started/using-extensions/) | Awaiting report | [#16](https://github.com/gunveer-sandhu/checkpoint-drive/issues/16) |
| [goose Desktop](https://goose-docs.ai/docs/getting-started/using-extensions/) | Awaiting report | [#17](https://github.com/gunveer-sandhu/checkpoint-drive/issues/17) |
| [Grok Build Agents Window](https://docs.grok.com/build/agents-window/mcp) | Awaiting report | [#18](https://github.com/gunveer-sandhu/checkpoint-drive/issues/18) |
| [JetBrains AI Assistant](https://www.jetbrains.com/help/ai-assistant/mcp.html) | Awaiting report | [#19](https://github.com/gunveer-sandhu/checkpoint-drive/issues/19) |
| [Kiro CLI](https://kiro.dev/docs/mcp/configuration/) | Awaiting report | [#20](https://github.com/gunveer-sandhu/checkpoint-drive/issues/20) |
| [Kiro IDE](https://kiro.dev/docs/mcp/configuration/) | Awaiting report | [#21](https://github.com/gunveer-sandhu/checkpoint-drive/issues/21) |
| [OpenCode](https://opencode.ai/docs/mcp-servers/) | Awaiting report | [#22](https://github.com/gunveer-sandhu/checkpoint-drive/issues/22) |
| [Windsurf](https://github.com/github/github-mcp-server/blob/main/docs/installation-guides/install-windsurf.md) | Awaiting report | [#23](https://github.com/gunveer-sandhu/checkpoint-drive/issues/23) |
| [Zed](https://zed.dev/docs/ai/mcp) | Awaiting report | [#24](https://github.com/gunveer-sandhu/checkpoint-drive/issues/24) |
<!-- compatibility:end -->

</details>

## Optional Node.js package

The separate package provides a CLI, local MCP server and developer adapters. To try the in-memory demo with Node.js 22.14 or newer, download `checkpoint-drive-0.6.0.tgz` from the [release](https://github.com/gunveer-sandhu/checkpoint-drive/releases/tag/v0.6.0). Run these commands beside the archive.

```sh
npm install --prefix ./checkpoint-local --offline --ignore-scripts --no-audit --no-fund ./checkpoint-drive-0.6.0.tgz
./checkpoint-local/node_modules/.bin/checkpoint-drive --demo resume_project '{"project":"Project Atlas"}'
```

From a source checkout, use the following.

```sh
npm ci
npm run build
node dist/cli.js --demo resume_project '{"project":"Project Atlas"}'
node dist/cli.js --demo recall '{"project":"Atlas","kind":"decision","include_history":true}'
```

The demo resets on exit and makes no Google requests. The [connector guide](docs/connectors.md) covers optional bridge and standalone setups. Standalone project discovery uses an additional Drive property. Check the original Sheet before switching modes.

## Useful links

- [How the Codex skill uses Drive](skills/checkpoint-drive/references/host-drive.md)
- [Storage format, tool arguments and recovery](docs/format.md)
- [Connector options and limitations](docs/connectors.md)
- [Contributing and testing](CONTRIBUTING.md)
- [MIT license](LICENSE) · Bundled dependencies retain their respective licenses.
