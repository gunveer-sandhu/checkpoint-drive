# Checkpoint Drive

**“Let’s continue Project Atlas.”** The Checkpoint Drive skill helps Codex find a project's Google Sheet by name, apply accepted decisions and pick up the last saved action. Use it on its own or alongside Project Checkpoint Kit.

[Skill](skills/checkpoint-drive/SKILL.md) · [v0.4.0 release](https://github.com/gunveer-sandhu/checkpoint-drive/releases/tag/v0.4.0) · [Contribute](CONTRIBUTING.md) · [MIT license](LICENSE)

## Install in Codex

Start with Google Drive connected in Codex. The connection needs Drive search and Sheets metadata and cell reads. Saving requires Sheets batch updates. Creating a new memory also requires permission to create files.

Paste this instruction into Codex.

```text
Use $skill-installer to install https://github.com/gunveer-sandhu/checkpoint-drive/tree/v0.4.0/skills/checkpoint-drive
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

## Other clients

The same memory format works with compatible native connectors or an explicitly configured Checkpoint Drive MCP server. Each host needs access to the same Sheet. Try the [disposable cross-client exercise](docs/interoperability.md) before connecting a new agent. Check [discovery differences](docs/connectors.md#discovery-across-modes) first.

## Optional Node.js package

The separate package provides a CLI, local MCP server and developer adapters. To try the in-memory demo with Node.js 22.14 or newer, download `checkpoint-drive-0.4.0.tgz` from the [release](https://github.com/gunveer-sandhu/checkpoint-drive/releases/tag/v0.4.0). Run these commands beside the archive.

```sh
npm install --prefix ./checkpoint-local --offline --ignore-scripts --no-audit --no-fund ./checkpoint-drive-0.4.0.tgz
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
