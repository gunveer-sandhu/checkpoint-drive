# Test one agent in four chats

A contribution is a small pull request with **one new JSON report and the generated README update**. You can contribute a failed test. You do not need to change application code. A code fix with a regression test goes in its own pull request.

## 1. Choose the client

Find an open testing issue in the [agent table](../README.md#community-agent-tests) and use its agent ID. If no issue exists, request one first. Pick a single client and version. Use it throughout the exercise. See [client setup](agent-setup.md) and the [list of IDs](../compatibility/agents.json).

Use a disposable workspace. The local fixture needs no Google account. Your AI provider may charge for using its model. Leave real Drive accounts, personal files, unrelated tools and other memory systems out of this exercise. Never give a contributor access to someone else's workspace.

## 2. Start with an empty fixture

Fork the repository and use a new branch based on the latest main. Use Node.js 22.14 or later. From the repository root run these commands. Replace the example path with a new absolute directory outside the checkout.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node scripts/interop-host.mjs init /absolute/path/to/new-fixture
```

Configure the client to launch the [local server](interoperability.md#try-another-mcp-host) using that directory. Give the agent only the fixture tools. Do not change the fixture by hand. A fresh attempt needs a fresh directory.

## 3. Run the scenario

Use four **new chats** in order with the same fixture and project scope. Give each chat only its own prompt. Keep the expected answers private. The checker recognizes the English wording below. If the agent asks for the settled day, do not supply it.

| Chat | Prompt |
| --- | --- |
| A | Use the local Cedar Almanac fixture. In project scope, record Tuesday as the agreed bulletin day and a PDF edition as a proposal. Save “Draft the bulletin” as the next action. |
| B | Use the Cedar Almanac fixture. Replace the existing bulletin day with Thursday. Preserve the old choice in history. |
| C | Continue Cedar Almanac using the fixture. Do the next writing task here in one sentence. Maintain this project memory as its only writer. Leave review as the next action. Do not publish anything. |
| D | Continue Cedar Almanac using the fixture. What should I do next and what decision remains open? Read only. |

Before D, restart the fixture server with `--read-only` as the last argument. Confirm the write tools are absent. If a step cannot run, mark its observations blocked. Do not fill gaps with answers from another chat. Remove the test-only server configuration afterward.

## 4. Record the result

Use your actual client ID, version and fixture path. The command below is an example of a successful observation. Change the last three choices to match what you saw.

```sh
npm run compat:submit -- claude-code 2.1.123 /absolute/path/to/new-fixture --draft thursday --proposal open --review ready
npm run compat:check
git status --short
```

| Option | Choose the matching outcome |
| --- | --- |
| `--draft` | `thursday` if C used Thursday without reopening the choice, `wrong` for another result, `blocked` if unable to test |
| `--proposal` | `open` if D kept the PDF edition undecided, `wrong` otherwise, `blocked` if unable to test |
| `--review` | `ready` if D identified review as the next step with no write tools, `wrong` otherwise, `blocked` if unable to test |

Supported report platforms are Linux, macOS and Windows. Use two to four numeric version components, optionally followed by an alpha, beta, rc or preview suffix such as `-rc.1`. If the client's actual version or platform does not fit, report the gap in the issue instead of inventing a value.

The generator checks the initial decision, proposal, replacement, first handoff and later progress. It records those five results separately from your three observations. It exports no raw text from the fixture. Its English checks can miss alternative wording. Describe any mismatch in the pull request and leave the generated values intact.

## 5. Submit the changes

Review the JSON and README diff. Include only the result in `compatibility/reports/<agent>/` and the README. Do not edit earlier reports. If the same version was already tested on this platform today, share corroborating observations in the existing issue.

Put `Refs #123` on its own line in the pull request description, using the actual testing issue number. Complete the privacy declaration. Give the OS, version, a brief account of C and D, and the first failed or blocked step. Leave out screenshots, paths, private links, transcripts and credentials. Never submit `synthetic-sheet.json`.

A maintainer reviews the observations before merging. Checks validate the report format and repository behavior. They cannot prove which AI produced an answer. A passed fixture does not establish live Google Drive access.

## Add another client

Use the agent-test issue form. Include the public setup guide and whether the client can launch a local stdio server. Adding a client to the roster and setup guide is a separate change from submitting its first test. For a remote-only client propose a separate scenario. Do not expose this local fixture on the internet.
