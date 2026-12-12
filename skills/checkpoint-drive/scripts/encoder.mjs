// Optional host-side inference. Paths are configured by the host, never by sheet cells or a prompt.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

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
            values.some((v) => !Array.isArray(v) || v.length !== 384 || !v.every(Number.isFinite))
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

export async function encodeLocal(texts) {
  const directory = process.env.CHECKPOINT_MODEL_DIR;
  if (!directory) return undefined;
  const python = process.env.CHECKPOINT_PYTHON || "python3";
  const values = [];
  for (let i = 0; i < texts.length; i += 512)
    values.push(...(await run(python, directory, texts.slice(i, i + 512))));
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
