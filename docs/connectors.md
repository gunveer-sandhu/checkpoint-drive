# Use a host's Google Drive connection

Use `bridge` when a host can run the CLI and already has authenticated Drive and Sheets operations. The host supplies five functions and keeps its credentials. Checkpoint Drive runs one [tool](format.md#tool-reference) through an in-process MCP client and server, sending storage requests to the host. Drive search alone is insufficient.

## Choose the discovery scope

- **Local CLI and `serve`** use [desktop authorization](google-setup.md) and discover accessible Sheets marked with the Drive property `pckMemory=1`.
- **Bridge** searches the host's accessible, untrashed native Sheets for the exact name prefix `PCK Memory — `. Use `--folder ID` to restrict discovery and creation to one folder's direct children. This option applies only to `bridge`. Set the same folder on the host relay. Without it, search spans the connector's accessible scope.

A prefixed local project can appear in bridge results if the host can access it. Bridge creation does not set the local discovery property. Check the file ID before creating another project. For ambiguous names, use `id:<spreadsheet ID>` from `list_projects`.

## Bind actions directly in a Node host

If a Node host can pass the authorized actions as JavaScript functions, use this shorter path. It calls the same memory engine directly. Use the bridge protocol below for a host that keeps the connector separate from the CLI.

```js
import { connectedDrive } from "checkpoint-drive/integrations/connected.mjs"

const memory = connectedDrive(actions, { folderId: "FOLDER_ID" })
const briefing = await memory.run("resume_project", { project: "Project Atlas" })
```

Supply `actions` from the host. The [structured action adapter](../integrations/agent-drive.mjs) expects `search`, `get_spreadsheet_metadata`, and `get_spreadsheet_cells`. It unwraps `structuredContent`, maps search `results` and `next_page_token` to Drive pages, and maps create responses from `fileId` and `title` to `id` and `name`. To enable authorized writes, supply `create_file` and `batch_update_spreadsheet` and explicitly pass `readOnly: false`. The adapter accepts functions only. A separate process cannot automatically inherit the host's authenticated actions.

The Codex trial used the Google Drive connector with this structured action convention and the CLI bridge below. For a different agent host, map equivalent operations and verify them in a test folder. Claude support has not been tested.

## Run one operation

The host launches a process like this and answers its requests until it exits.

```sh
checkpoint-drive --read-only --folder FOLDER_ID bridge resume_project '{"project":"Project Atlas"}'
```

Pass tool arguments as inline JSON. Standard input is reserved for replies. Each message is one newline-terminated JSON object. For example, the first stdout request and a possible stdin reply are

```jsonl
{"type":"request","id":1,"method":"search","args":{"prefix":"PCK Memory — ","folderId":"FOLDER_ID"}}
{"id":1,"result":{"files":[{"id":"fake1","name":"PCK Memory — Atlas","url":"https://docs.google.com/spreadsheets/d/fake1/edit"}],"complete":true}}
```

Answer each request exactly once with the same numeric ID. On failure send `{"id":1,"error":"Connector failed"}` using the active ID. Never forward credentials or raw error bodies. Keep stdin open for subsequent requests. Success emits a final object with `type` set to `result` and the tool output in `result`, then exits zero. Errors go to stderr with a nonzero exit.

## Bind the host API

Create one [relay](../integrations/drive-relay.mjs) per command. Supply async functions returning unwrapped objects. Throw on errors or truncated data.

| Binding | Required behavior |
| --- | --- |
| `search(query, pageToken)` | Return one Drive page with `files`, `nextPageToken` and `incompleteSearch`. Include each file's `id`, `name`, `mimeType`, `url` and `parents`. The relay follows page tokens. |
| `create(name, mimeType, folderId)` | Create a blank spreadsheet in the requested location. Return `{id,name,url}`. Map the Drive web link to `url` for both file bindings. |
| `metadata(id)` | Return `spreadsheetId` and `sheets[].properties` with `sheetId`, `title` and `gridProperties.rowCount`. |
| `cells(id, ranges)` | Fetch A1 ranges as Sheets grid data. Return `spreadsheetId`, sheet IDs and titles, and each sheet's `data[].startRow` and `rowData[].values[]`. Preserve `userEnteredValue`, `dataValidation` and `chipRuns`. |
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

## Limits and recovery

Keep rows contiguous on all seven tabs, with plain text in A–I. The relay reads A–J in bounded 500-row blocks through the end of each tab. It rejects gaps inside populated data. Each read transfers the full project, even for a paginated briefing. The operation timeout is 30 minutes.

Use one writer. For an uncertain append, run `recall` with the project ID, record ID and `include_history:true` before retrying. Reuse the same `request_id` and content for an identical retry. If creation or initialization fails, inspect the destination for a partial Sheet first. A matching name alone does not establish that initialization succeeded.
