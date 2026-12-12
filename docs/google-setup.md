# Connect Checkpoint Drive to Google

Sign in once per computer from a terminal. The CLI and local MCP server share the same Google connection when they use the same configuration directory. A change of AI provider leaves your spreadsheets in Drive.

## 1. Create a desktop client

1. In [Google Cloud Console](https://console.cloud.google.com/), choose a project dedicated to Checkpoint Drive. Enable both the [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com) and the [Google Sheets API](https://console.cloud.google.com/apis/library/sheets.googleapis.com) in that project. See [Google's API setup guide](https://developers.google.com/workspace/guides/enable-apis).
2. In Google Auth Platform, [configure the consent screen](https://developers.google.com/workspace/guides/configure-oauth-consent). For a personal Google account, choose **External**. While testing, add your Google account under **Audience → Test users**. Under **Data Access**, add only `https://www.googleapis.com/auth/drive.file`.
3. In [Clients](https://console.cloud.google.com/auth/clients), choose **Create client → Desktop app**. Download its JSON file and keep it in a private location outside the repository. Checkpoint Drive expects the `installed` section of a [desktop client](https://developers.google.com/identity/protocols/oauth2/native-app). A web app client or service account file will fail.

## 2. Sign in locally

Run this command with the path to your downloaded file. When running from a built source checkout, replace `checkpoint-drive` with `node dist/cli.js`.

```sh
checkpoint-drive auth /path/to/client.json
```

Open the displayed Google URL on the **same computer** within five minutes. Select the account where you'll keep your project memory. Review the requested permissions and follow Google's prompts. A temporary callback on `127.0.0.1` receives Google's response. Check the terminal for confirmation, then restart any running Checkpoint Drive servers. The command uses a fresh PKCE challenge for each sign-in. It requests offline access so that future sessions can refresh credentials automatically.

## 3. Understand discovery and access

- Google supports the [per-file permission for Drive](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) and [the same scope for Sheets](https://developers.google.com/workspace/sheets/api/scopes). This grants read and write access to files the app created or was specifically granted. Checkpoint Drive searches for its own marked memory spreadsheets. It does not crawl your account or automatically import existing Docs.
- A folder ID by itself does not grant permission. If an existing destination folder is inaccessible, create the memory in My Drive and move its spreadsheet in the Drive interface. Check the destination's sharing settings before moving personal information.
- On another computer, use the same desktop client and Google account, then repeat the sign-in step. Switching Google Cloud apps can change which files are visible. Signing into a different AI account does not transfer your Google identity.
- Agents connected to this local server use its Google identity. Only connect trusted clients. Keep this server local. A chat product's separate Google Drive integration has its own permissions and does not automatically connect to the CLI.

## Local credentials and recovery

The CLI stores the desktop client ID, optional client secret, and refresh token in a **plaintext** file at `~/.config/checkpoint-drive/credentials.json`. Access tokens stay in memory. On Unix, the configuration directory must belong to you with mode `700` and the file must be private, normally mode `600`. On Windows, use a directory accessible only to your account.

To isolate accounts, set `CHECKPOINT_DRIVE_HOME` to a different absolute, private directory for each account, in both your terminal and your local MCP configuration. Keep these directories outside source checkouts and synced folders. Never paste credential files into an AI chat or bug report.

If an external OAuth app is in **Testing**, Google [expires refresh tokens after seven days](https://developers.google.com/identity/protocols/oauth2#expiration) for this scope. When authorization expires, run the sign-in command again and restart the server.

To disconnect, stop the server, revoke the app in [Google Account connections](https://myaccount.google.com/connections), then remove the local credentials file. No project spreadsheet needs to be deleted.
