# Choose an agent for a local test

Pick the client and version you actually use. Each link below describes a setup route. A client earns a recorded result only through the [fictional handoff exercise](interoperability.md#try-another-mcp-host).

1. Build the checkout and initialize a new fixture as shown in the exercise. Use a disposable workspace or test profile.
2. Find the client's local MCP server settings below. Choose **stdio**, which lets the client launch a local process. Supply the absolute Node executable path and the three arguments from the exercise in order. Some clients combine them into one array or command line.
3. Keep only the fixture tools available to the test. Use the same fixture across fresh chats. Restart the server with the additional `--read-only` argument for the final chat.
4. Remove the test configuration afterward. Report the actual client and version, any setup changes and what you observed. Keep private paths, account data and transcripts out of the report.

The fixture requires no Google account or paid model API. The client may still require its own sign-in or charge for model use. Examples in the linked guides may launch unrelated servers. Reuse only their configuration format. For this exercise always launch the repository's local fixture.

## Client setup references

| Client | Where to configure the fixture |
| --- | --- |
| [Antigravity CLI](https://antigravity.google/docs/mcp/?tab=cli) | Select the local process option in the MCP manager. |
| [Antigravity IDE](https://antigravity.google/docs/mcp/?tab=ide) | Open MCP Servers in the agent panel and configure a custom server. |
| [Claude Code](https://code.claude.com/docs/en/mcp) | Use a project-scoped stdio server in the test workspace. |
| [Claude Desktop](https://modelcontextprotocol.io/docs/develop/connect-local-servers) | Add a local entry to the desktop configuration and restart the app. |
| [Cline CLI](https://docs.cline.bot/mcp/mcp-overview) | Use the CLI's local server settings. |
| [Cline in VS Code](https://docs.cline.bot/mcp/mcp-overview) | Open Configure MCP Servers from the Cline panel. |
| [Codex CLI](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) | Configure a local MCP command. Check which other Codex surfaces share this configuration. |
| [Codex desktop](https://learn.chatgpt.com/docs/extend/mcp) | Open the desktop app's MCP settings in a local workspace and select STDIO. |
| [Codex IDE extension](https://developers.openai.com/codex/mcp/) | Use the extension's local MCP configuration. Record the editor and extension versions. |
| [Continue in VS Code](https://docs.continue.dev/customize/deep-dives/mcp) | Add a stdio entry and use agent mode. |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers) | Select STDIO in the CLI's MCP setup. |
| [GitHub Copilot in VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration) | Check the workspace file and server key for your installed version. |
| [Cursor](https://github.com/github/github-mcp-server/blob/main/docs/installation-guides/install-cursor.md) | Follow the local configuration layout in GitHub's Cursor guide. Substitute the entire fixture command. |
| [Devin Local](https://docs.devin.ai/desktop/devin-local/customizations) | Add a local command to the test project's MCP configuration. |
| [Gemini CLI](https://geminicli.com/docs/tools/mcp-server/) | Use an existing working installation. [Google is transitioning this client to Antigravity](https://geminicli.com/). Keep results separate. |
| [goose CLI](https://goose-docs.ai/docs/getting-started/using-extensions/) | Choose a command-line extension. |
| [goose Desktop](https://goose-docs.ai/docs/getting-started/using-extensions/) | Add a custom extension using the local command. |
| [Grok Build Agents Window](https://docs.grok.com/build/agents-window/mcp) | Choose a stdio entry for the local Agents Window. |
| [JetBrains AI Assistant](https://www.jetbrains.com/help/ai-assistant/mcp.html) | Set up AI Assistant as the client that launches the server. |
| [Kiro CLI](https://kiro.dev/docs/mcp/configuration/) | Use local MCP settings and note the installed CLI generation. |
| [Kiro IDE](https://kiro.dev/docs/mcp/configuration/) | Use the disposable workspace's Kiro MCP settings. |
| [OpenCode](https://opencode.ai/docs/mcp-servers/) | Choose a local entry and combine the executable and arguments in the command array. |
| [Windsurf](https://github.com/github/github-mcp-server/blob/main/docs/installation-guides/install-windsurf.md) | Follow the local configuration layout in GitHub's Windsurf guide. Substitute the entire fixture command. |
| [Zed](https://zed.dev/docs/ai/mcp) | Add a local context server under AI settings. |

## Other clients and connections

For a client missing from the [roster](../compatibility/agents.json), propose its exact name, version, official setup link and whether it can launch a local process. Include the setup change another contributor would need to repeat the exercise. Record different client surfaces separately, even when they share configuration.

[ChatGPT on the web](https://learn.chatgpt.com/docs/extend/mcp) uses remote MCP tools. Other hosted agents may also need a remote endpoint. Keep this test server local. Propose a separate test plan for those clients. A native Google connector also needs a [separate check](connectors.md#discovery-across-modes) with explicit permission for a disposable project. No live Drive data belongs in this exercise.
