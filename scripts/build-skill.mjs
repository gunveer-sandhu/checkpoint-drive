import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const target = new URL("../skills/checkpoint-drive/scripts/resolve.mjs", import.meta.url);
const result = await build({
  absWorkingDir: root,
  entryPoints: ["src/skill.ts"],
  platform: "neutral",
  format: "esm",
  target: "es2022",
  bundle: true,
  write: false,
  banner: {
    js: "// Generated from src/skill.ts by npm run build:skill. No network, file access or external imports.",
  },
});
const contents = result.outputFiles[0].text;
if (process.argv.includes("--check")) {
  if ((await readFile(target, "utf8")) !== contents)
    throw new Error("Regenerate the skill with npm run build:skill.");
} else {
  await writeFile(target, contents);
}
