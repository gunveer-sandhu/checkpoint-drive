# Google Drive connection options

## Codex skill

[Install the self-contained skill](../README.md#install-in-codex) in Codex with Google Drive already connected. Codex uses the native actions directly. No separate login, credentials file, CLI, MCP server or adapter is required.

| Task | Required connected actions |
| --- | --- |
| Discover projects | Search Drive across all matching result pages |
| Resume and recall | Read spreadsheet metadata and bounded cell ranges, including replacement links |
| Preview a migration | Read the selected Docs, source locations and complete destination history |
| Apply an approved migration | Recheck the source and destination, append the approved Sheet rows and confirm each by ID |
| Save a decision, replacement or checkpoint | Update Sheets in a batch and read back the written record |
| Create a memory on request | Create a Google spreadsheet, initialize the seven tabs and verify them |

On the next turn, ask `$checkpoint-drive List my project memories without changing anything.` Then try “Let’s continue Project Atlas” in a fresh chat with a saved project name. Skill selection is model-driven. Use `$checkpoint-drive` explicitly if Codex misses the cue. Restart Codex if the new skill is unavailable.

A preview-only connector cannot establish a complete briefing. If an operation is unavailable, report that gap and keep the user's scope intact. See the [native workflow](../skills/checkpoint-drive/references/host-drive.md) for the full procedure.

## Discovery across modes

- **Skill, Node adapter and bridge** use the exact spreadsheet name prefix `PCK Memory — ` within the authorized scope. Migration uses only the Docs explicitly selected for that purpose. For a folder restriction in bridge mode, supply `--folder ID` and the same folder to the relay. This covers direct children only.
- **Standalone CLI and MCP server** use [desktop authorization](google-setup.md) and discover accessible Sheets marked with the Drive property `pckMemory=1`. Standalone creation sets the property. Native and bridge creation use the name prefix alone.

A prefixed standalone Sheet can be found by the skill if Codex has access. A skill-created Sheet may be absent from standalone results. Check the original file first. Never create a new memory to resolve a failed lookup. For ambiguous matches, identify the correct spreadsheet by ID before proceeding.

## Optional standalone CLI and MCP server

Use the [Node package](../README.md#optional-nodejs-package) for a separate local connection. Follow the [desktop setup guide](google-setup.md). The examples use `checkpoint-drive` for the installed executable or `node dist/cli.js` in a built checkout.

```sh
checkpoint-drive auth /path/to/client.json
checkpoint-drive --read-only list_projects
```

For MCP over stdio, configure absolute paths. The installed script is `checkpoint-local/node_modules/checkpoint-drive/dist/cli.js`. A source build uses `dist/cli.js`.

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

Equivalent TOML configuration

```toml
[mcp_servers.checkpoint-drive]
command = "/absolute/path/to/node"
args = ["/absolute/path/to/dist/cli.js", "--read-only", "serve"]
```

Add `"--demo"` before `"serve"` for an offline rehearsal. Remove `"--read-only"` only for an authorized writer. This flag limits the process's tools and leaves Google permissions unchanged.

## Optional Node adapter

If a Node host can pass the authorized actions as JavaScript functions, use this shorter path. It calls the same memory engine directly. Use the bridge protocol below for a host that keeps the connector separate from the CLI.

```js
import { connectedDrive } from "checkpoint-drive/integrations/connected.mjs"

const memory = connectedDrive(actions, { folderId: "FOLDER_ID" })
const briefing = await memory.run("resume_project", { project: "Project Atlas" })
```

Supply `actions` from the host. The [structured action adapter](../integrations/agent-drive.mjs) expects `search`, `get_spreadsheet_metadata`, and `get_spreadsheet_cells`. It unwraps `structuredContent`, maps search `results` and `next_page_token` to Drive pages, and maps create responses from `fileId` and `title` to `id` and `name`. To enable authorized writes, supply `create_file` and `batch_update_spreadsheet` and explicitly pass `readOnly: false`. The adapter accepts functions only. A separate process cannot automatically inherit the host's authenticated actions.

The CLI bridge was exercised through a live Codex Drive connection with fictional data. Standalone desktop OAuth remains unverified in live use.

## Optional CLI bridge

Use this protocol when a host keeps its connector separate from the Node process. The host launches one command and answers its requests until it exits. Running the command alone waits for replies.

```sh
checkpoint-drive --read-only --folder FOLDER_ID bridge resume_project '{"project":"Project Atlas"}'
```

Pass tool arguments as inline JSON. Standard input is reserved for replies. Each message is one newline-terminated JSON object. For example, the first stdout request and a possible stdin reply are

```jsonl
{"type":"request","id":1,"method":"search","args":{"prefix":"PCK Memory — ","folderId":"FOLDER_ID"}}
{"id":1,"result":{"files":[{"id":"fake1","name":"PCK Memory — Atlas","url":"https://docs.google.com/spreadsheets/d/fake1/edit"}],"complete":true}}
```

Answer each request exactly once with the same numeric ID. On failure send `{"id":1,"error":"Connector failed"}` using the active ID. Never forward credentials or raw error bodies. Keep stdin open for subsequent requests. Success emits a final object with `type` set to `result` and the tool output in `result`, then exits zero. Errors go to stderr with a nonzero exit.

### Bind the host API

Create one [relay](../integrations/drive-relay.mjs) per command. Supply async functions returning unwrapped objects. Throw on errors or truncated data.

| Binding | Required behavior |
| --- | --- |
| `search(query, pageToken)` | Return one Drive page with `files`, `nextPageToken` and `incompleteSearch`. Include each file's `id`, `name`, `mimeType`, `url` and `parents`. The relay follows page tokens. |
| `create(name, mimeType, folderId)` | Create a blank spreadsheet in the requested location. Return `{id,name,url}`. Map the Drive web link to `url` for both file bindings. |
| `metadata(id)` | Return `spreadsheetId` and `sheets[].properties` with `sheetId`, `title` and `gridProperties.rowCount`. |
| `cells(id, ranges)` | Fetch A1 ranges as Sheets grid data. Return `spreadsheetId`, sheet IDs and titles, and each sheet's `data[].startRow`, `data[].startColumn` and `rowData[].values[]`. Preserve `userEnteredValue`, `dataValidation` and `chipRuns`. |
| `batch(id, requests)` | Submit the supplied Sheets batch update. Resolve only after confirmed success. |

Host pseudocode for the command above, with `lines` reading stdout and `sendLine` writing stdin.

```js
import { createDriveRelay } from "./integrations/drive-relay.mjs"

const dispatch = createDriveRelay(api, { folderId: "FOLDER_ID", readOnly: true })
let result
for await (const line of lines) {
  const message = JSON.parse(line)
  if (message.type === "result") {
    result = message.result
    break
  }
  if (message.type !== "request") throw new Error("Unexpected message")
  let reply
  try {
    reply = { id: message.id, result: await dispatch(message) }
  } catch {
    reply = { id: message.id, error: "Connector failed" }
  }
  await sendLine(JSON.stringify(reply))
}
// Check the process exit status and final result before reporting success.
```

### Bridge limits and recovery

Keep rows contiguous on all seven tabs, with plain text in A–I. The relay reads A–J in bounded 500-row blocks through the end of each tab. It rejects gaps inside populated data. The CLI bridge reads a full project even for paginated outputs. The in-process adapter can use [selective resume](format.md#selective-resume). The operation timeout is 30 minutes.

Use one writer. For an uncertain append, run `recall` with the project ID, record ID and `include_history:true` before retrying. Reuse the same `request_id` and content for an identical retry. If creation or initialization fails, inspect the destination for a partial Sheet first. A matching name alone does not establish that initialization succeeded.
