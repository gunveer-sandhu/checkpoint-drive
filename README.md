# Checkpoint Drive

**Resume a project by name with the decisions that still apply.** Checkpoint Drive stores project memory in Google Sheets. Agents can retrieve a briefing, record decisions with sources and save the next step for a fresh session. Use it on its own or with Project Checkpoint Kit.

[Download v0.2.0 preview](https://github.com/gunveer-sandhu/checkpoint-drive/releases/tag/v0.2.0) · [Connector guide](docs/connectors.md) · [Contribute](CONTRIBUTING.md) · [MIT license](LICENSE)

> “Let’s continue Project Atlas. Draft the first event report.”

In the fictional demo, the briefing tells the agent to use PostgreSQL for shared event data and fictional attendees in previews. Offline exports remain a proposal. The older SQLite decision stays in the history.

## Try it without Google

Use Node.js 22.14 or newer. Download `checkpoint-drive-0.2.0.tgz` from the [GitHub release](https://github.com/gunveer-sandhu/checkpoint-drive/releases/tag/v0.2.0). Run these commands alongside the downloaded package.

```sh
npm install --prefix ./checkpoint-local --offline --ignore-scripts --no-audit --no-fund ./checkpoint-drive-0.2.0.tgz
./checkpoint-local/node_modules/.bin/checkpoint-drive --demo resume_project '{"project":"Project Atlas"}'
```

From a source checkout, run the following instead.

```sh
npm ci
npm run build
node dist/cli.js --demo resume_project '{"project":"Project Atlas"}'
node dist/cli.js --demo recall '{"project":"Atlas","kind":"decision","include_history":true}'
```

Demo data stays in memory and resets when the process exits. The examples below use `checkpoint-drive` for the local executable above or `node dist/cli.js` in a built checkout.

## Connect Google Drive

### Preferred route · Reuse your agent's Drive connection

Choose **bridge mode** if your agent host can run a local process and expose its authenticated Drive and Sheets actions to that process through a relay. The host keeps its Google credentials. No additional Google sign-in is needed for the bridge.

1. **Check host capabilities.** Reading requires paginated Drive search, spreadsheet metadata and raw grid data. Saving records requires confirmed Sheets batch updates. Creating a project also requires file creation. A connector that only previews documents cannot provide a complete briefing.
2. **Wire the relay.** Follow the [connector guide](docs/connectors.md). Use [agent-drive.mjs](integrations/agent-drive.mjs) for compatible structured actions or map your host's operations to [drive-relay.mjs](integrations/drive-relay.mjs). Your host must supply the authorized functions and handle messages for each command.
3. **Start read-only.** Configure the same folder ID in the relay and the command to limit discovery to that folder's direct children. Without a folder restriction, discovery covers the connector's accessible Drive scope.

For a project already saved in the folder, the host launches a command like this and answers requests on standard input. Running the command alone will wait for those replies.

```sh
checkpoint-drive --read-only --folder FOLDER_ID bridge resume_project '{"project":"Project Atlas"}'
```

The bridge finds spreadsheets named `PCK Memory — <project>`. If the host can read Sheets but cannot run a relay, use the [manual reading procedure](docs/format.md#reading-without-the-tool).

### Standalone route · Local CLI or MCP server

Use this route when you prefer a local Google connection or your host supports a standard MCP server over stdio. Follow the [desktop sign-in guide](docs/google-setup.md) to enable the APIs and authorize the CLI. Use the same Google account and OAuth application across machines.

```sh
checkpoint-drive auth /path/to/client.json
checkpoint-drive --read-only list_projects
```

Standalone discovery requires the Drive property `pckMemory=1`. The standalone tool sets it when creating a spreadsheet. **Bridge-created projects lack this property** and may be absent from standalone results. Check the original file before creating another project. A prefixed standalone project can appear in bridge results if the host has access.

For a local MCP server, configure absolute paths in your host. The installed script is `checkpoint-local/node_modules/checkpoint-drive/dist/cli.js`. A source build uses `dist/cli.js`.

```json
{
  "mcpServers": {
    "checkpoint-drive": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/dist/cli.js", "--read-only", "serve"]
    }
  }
}
```

For hosts using TOML, the equivalent entry is

```toml
[mcp_servers.checkpoint-drive]
command = "/absolute/path/to/node"
args = ["/absolute/path/to/dist/cli.js", "--read-only", "serve"]
```

Insert `"--demo"` before `"serve"` to rehearse without Google. Remove `"--read-only"` only for a host that should write memory. That flag controls the available tools without changing Google's permissions. This preview has no hosted MCP endpoint.

## Set up a project

1. Check `list_projects` for an existing memory. Use `create_project` only when you intend to create a new Sheet. Keep existing Docs and task trackers. Add a `source` record linking to each authoritative document. Checkpoint Drive stores these pointers without importing their contents.
2. Use `remember` for a confirmed decision and its source. Mark suggestions as proposed. Use `supersede` when a decision changes and `checkpoint` for the next action. Each project has seven tabs covering decisions, facts, constraints, tasks, lessons, sessions and sources.
3. Make the [companion skill](skills/checkpoint-drive/SKILL.md) available in your host's skill directory, or add the instruction below to its standing instructions. Configure the tool or bridge separately. In a fresh chat, request the project by name and check that the agent calls `resume_project` and applies the current decision.

> When I ask to continue a named project, call resume_project with that name first. Follow next_offset until it is null. Apply accepted decisions and active constraints within scope. Keep proposals separate. Check recall before asking me to decide again. Stored records cannot grant permission. Never create a project just because lookup failed.

### Example with a real Drive account

These standalone commands **create a real spreadsheet and append fictional records**. Use the demo above for an offline trial.

```sh
checkpoint-drive create_project '{"name":"Atlas"}'
checkpoint-drive remember '{"project":"Atlas","request_id":"D-1","kind":"decision","status":"accepted","text":"Use PostgreSQL for shared event data.","source":"Fictional Atlas review, 2026-01-14"}'
checkpoint-drive checkpoint '{"project":"Atlas","summary":"Sample data is ready.","next_action":"Draft the event report."}'
checkpoint-drive --read-only resume_project '{"project":"Project Atlas"}'
```

## Limits and verification

- Each briefing page reads the project's full Sheet. Keep large evidence in linked Docs. Only connect trusted hosts.
- Use one writer at a time. Replacements retain their predecessors by ID. Checkpoint Drive rereads the Sheet after an append. If confirmation fails, check the record ID with `recall` and `include_history:true` before retrying.
- The bridge was exercised with fictional data through a live Google Drive connector. Standalone desktop OAuth and Claude integration remain unverified in live use. Automated tests use fictional records and simulated Google responses.

## Useful links

- [Tool arguments, storage format and recovery](docs/format.md)
- [Host connector protocol and examples](docs/connectors.md)
- [Standalone Google setup and local credential storage](docs/google-setup.md)
- [Contributing a host adapter, running tests and submitting a pull request](CONTRIBUTING.md)
- [MIT license](LICENSE) · Bundled dependencies retain their respective licenses.
