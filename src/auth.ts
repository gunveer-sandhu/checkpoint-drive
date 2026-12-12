import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";
import { z } from "zod";

const SCOPE = "https://www.googleapis.com/auth/drive.file";
const AUTH = "checkpoint-drive auth /path/to/client.json";
const DESKTOP = z.object({
  client_id: z.string().trim().min(1),
  client_secret: z.string().min(1).optional(),
});
const SESSION = DESKTOP.extend({ refresh_token: z.string().min(1) });
const FILE = "credentials.json";

function configDir() {
  const dir = process.env.CHECKPOINT_DRIVE_HOME || join(homedir(), ".config", "checkpoint-drive");
  if (!isAbsolute(dir)) throw new Error("CHECKPOINT_DRIVE_HOME must be an absolute path.");
  return dir;
}

async function requirePrivate(path: string, type: "directory" | "file") {
  const stat = await lstat(path);
  if (!(type === "file" ? stat.isFile() : stat.isDirectory()))
    throw new Error("Unexpected config path.");
  if (process.platform !== "win32" && (stat.uid !== process.getuid!() || stat.mode & 0o077)) {
    throw new Error("Config must be private.");
  }
}

async function save(session: z.infer<typeof SESSION>) {
  const dir = configDir();
  const temp = join(dir, "." + randomUUID());
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await requirePrivate(dir, "directory");
    await writeFile(temp, JSON.stringify(session), { mode: 0o600, flag: "wx" });
    await rename(temp, join(dir, FILE));
  } catch {
    await rm(temp, { force: true }).catch(() => {});
    throw new Error(
      "Could not save credentials. Use a private, writable CHECKPOINT_DRIVE_HOME (mode 700 on Unix).",
    );
  }
}

// Select only the desktop client fields. The OAuth endpoints always come from
// Google's library, even if the supplied JSON includes other URLs.
function clientFor({ client_id, client_secret }: z.infer<typeof DESKTOP>) {
  return new OAuth2Client({ client_id, client_secret, transporterOptions: { timeout: 20_000 } });
}

async function browserSignIn(client: OAuth2Client, challenge: string) {
  const state = randomBytes(32).toString("base64url");
  const server = createServer();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Could not open local sign-in callback.");
    const redirect = `http://127.0.0.1:${address.port}/`;
    const url = client.generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      scope: SCOPE,
      redirect_uri: redirect,
      state,
      code_challenge: challenge,
      code_challenge_method: CodeChallengeMethod.S256,
    });
    const code = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Google sign-in timed out after five minutes.")),
        300_000,
      );
      server.on("close", () => clearTimeout(timeout));
      server.on("request", (req, res) => {
        const callback = URL.parse(req.url ?? "", redirect);
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Connection", "close");
        if (
          req.method !== "GET" ||
          !callback ||
          callback.origin !== new URL(redirect).origin ||
          callback.pathname !== "/" ||
          callback.searchParams.get("state") !== state
        ) {
          res.writeHead(400).end("Invalid sign-in callback.");
          return;
        }
        const value = callback.searchParams.get("code");
        if (!value || callback.searchParams.has("error")) {
          res.writeHead(400).end("Sign-in cancelled. Return to your terminal.");
          reject(new Error("Google sign-in was declined or incomplete."));
          return;
        }
        res.end("Sign-in response received. Return to your terminal to confirm completion.");
        resolve(value);
      });
      console.error("Open this Google sign-in link on this computer within five minutes:\n" + url);
    });
    return { code, redirect_uri: redirect };
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

/** Interactive CLI only. Never initiate browser login from the MCP server. */
export async function login(clientFile: string): Promise<void> {
  let desktop: z.infer<typeof DESKTOP>;
  try {
    desktop = DESKTOP.parse(JSON.parse(await readFile(clientFile, "utf8")).installed);
  } catch {
    throw new Error("Provide a readable Google OAuth Desktop app client JSON file.");
  }
  const client = clientFor(desktop);
  const { codeChallenge, codeVerifier } = await client.generateCodeVerifierAsync();
  if (!codeChallenge) throw new Error("Could not prepare Google sign-in.");
  const callback = await browserSignIn(client, codeChallenge);
  const { tokens } = await client.getToken({ ...callback, codeVerifier }).catch(() => {
    // OAuth library errors may contain the request body.
    throw new Error("Google could not complete sign-in. Check the desktop client and try again.");
  });
  if (tokens.scope && tokens.scope.trim() !== SCOPE) {
    throw new Error(
      "Unexpected Google permissions. Use a dedicated desktop client with only drive.file.",
    );
  }
  if (!tokens.refresh_token) throw new Error("No offline access granted. Sign in again with Google.");
  await save({ ...desktop, refresh_token: tokens.refresh_token });
  console.error("Google sign-in saved. Restart any running Checkpoint Drive servers.");
}

async function loadClient() {
  const dir = configDir();
  const path = join(dir, FILE);
  try {
    await requirePrivate(dir, "directory");
    await requirePrivate(path, "file");
    const session = SESSION.parse(JSON.parse(await readFile(path, "utf8")));
    const client = clientFor(session);
    client.setCredentials({ refresh_token: session.refresh_token });
    return client;
  } catch {
    throw new Error(`Google credentials missing, invalid, or not private. Run ${AUTH} in a terminal.`);
  }
}

/** Load on first use. The SDK caches access tokens in memory and refreshes them as needed. */
export function tokenProvider(): () => Promise<string> {
  let client: OAuth2Client | undefined;
  return async () => {
    client ??= await loadClient();
    try {
      const { token } = await client.getAccessToken();
      if (token) return token;
    } catch {
      // Never send an OAuth transport error to a client.
    }
    throw new Error(`Google authorization failed. Check connectivity, then run ${AUTH} if needed.`);
  };
}
