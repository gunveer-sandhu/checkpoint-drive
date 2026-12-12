// Optional host-side inference. Paths are configured by the host, never by sheet cells or a prompt.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

// Only inspect the host's fixed per-user location. Never search the workspace.
function defaultRoot() {
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    return local && isAbsolute(local) ? join(local, "Checkpoint Drive") : undefined;
  }
  const { HOME: home, XDG_DATA_HOME: xdg } = process.env;
  if (process.platform === "linux" && xdg && isAbsolute(xdg))
    return join(xdg, "checkpoint-drive");
  if (!home || !isAbsolute(home)) return;
  if (process.platform === "darwin")
    return join(home, "Library", "Application Support", "Checkpoint Drive");
  if (process.platform === "linux") return join(home, ".local", "share", "checkpoint-drive");
}

function configuration() {
  const { CHECKPOINT_MODEL_DIR: directory, CHECKPOINT_PYTHON: python } = process.env;
  if (directory === "") return { source: "environment", status: "disabled" };
  if (directory) return { source: "environment", directory, python: python || "python3" };
  const root = defaultRoot();
  if (!root || !existsSync(join(root, "model"))) return { source: "none", status: "missing" };
  return {
    source: "automatic",
    directory: join(root, "model"),
    python:
      python || join(root, "venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"),
  };
}

function run(python, directory, texts) {
  return new Promise((resolve, reject) => {
    const args = [
      "-I",
      "-B",
      fileURLToPath(new URL("encode.py", import.meta.url)),
      "--model-dir",
      directory,
    ];
    const child = execFile(
      python,
      args,
      { timeout: 120000, maxBuffer: 16 * 1024 * 1024 },
      (err, out) => {
        if (err)
          return reject(
            new Error("Local MiniLM failed. Check the interpreter, dependencies and model files."),
          );
        try {
          const values = JSON.parse(out);
          if (
            !Array.isArray(values) ||
            values.length !== texts.length ||
            values.some((v) => {
              if (!Array.isArray(v) || v.length !== 384 || !v.every(Number.isFinite)) return true;
              const norm = Math.hypot(...v);
              return !norm || !Number.isFinite(norm);
            })
          )
            throw new Error();
          resolve(values);
        } catch {
          reject(new Error("Invalid response from local MiniLM."));
        }
      },
    );
    child.stdin.on("error", () => reject(new Error("Local MiniLM input failed.")));
    child.stdin.end(JSON.stringify(texts));
  });
}

// Probe inference end to end with a fixed phrase. Do not disclose paths or process errors.
export async function probeEncoder() {
  const config = configuration();
  if (config.status) return config;
  try {
    await run(config.python, config.directory, ["Checkpoint Drive readiness"]);
    return { source: config.source, status: "ready" };
  } catch {
    return { source: config.source, status: "unavailable" };
  }
}

export async function encodeLocal(texts) {
  const config = configuration();
  if (config.status) return undefined;
  const values = [];
  try {
    for (let i = 0; i < texts.length; i += 512)
      values.push(...(await run(config.python, config.directory, texts.slice(i, i + 512))));
  } catch (error) {
    // An optional, auto-detected model may be incomplete. Never return a partial batch.
    if (config.source === "automatic") return undefined;
    throw error;
  }
  return values;
}

// For a longer lookup request, encode the original and its subject together.
// Preserve the original wording for keyword, ID and graph matching.
export async function encodeQuery(task) {
  const text = task.trim();
  const subject = text.replace(
    /^(?:please\s+)?(?:show|find|list|explain|summari[sz]e|describe|recall|look up)\s+(?:me\s+)?/iu,
    "",
  );
  const focused = subject !== text && subject.split(/\s+/u).length >= 3;
  const vectors = await encodeLocal(focused ? [text, subject] : [text]);
  if (!vectors || !focused) return vectors?.[0];
  // The resolver normalizes the sum before computing cosine similarity.
  return vectors[0].map((v, i) => v + vectors[1][i]);
}
