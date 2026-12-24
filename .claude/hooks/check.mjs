// Runs the repo checks. As a Stop hook it checks only sides changed since they last passed.
// By hand: node .claude/hooks/check.mjs --all
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const all = process.argv.includes("--all");
const stampDir = path.join(root, "node_modules/.cache/claude-check");

const checks = [
  {
    name: "api checks",
    sources: ["api/src", "api/test", "api/test-db", "api/dev.ts", "api/reindex.ts", "api/tsconfig.json", "eval/score.ts", "eval/questions.ts", "eval/questions.test.ts", "eval/write-questions.ts", "eval/score.test.ts", "eval/retrieve.ts", "eval/injection.ts", "eval/answers.ts", "eval/grading-sheet.ts", "eval/judge.ts", "eval/judge.test.ts", "eval/langfuse.ts", "eval/langfuse.test.ts"],
    cwd: "api",
    command: "bun run check",
    args: [],
    shell: true, // bun is a .cmd shim on Windows
  },
  {
    name: "frontend types",
    sources: ["frontend/src", "frontend/tsconfig.json"],
    cwd: "frontend",
    command: process.execPath,
    args: ["node_modules/typescript/bin/tsc", "--noEmit"],
  },
  {
    name: "frontend tests",
    sources: ["frontend/src", "frontend/test"],
    cwd: "frontend",
    command: "bun test ./test",
    args: [],
    shell: true,
  },
];

function newestChange(target) {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.mtimeMs;
  return fs
    .readdirSync(target)
    .reduce((newest, name) => Math.max(newest, newestChange(path.join(target, name))), stat.mtimeMs);
}

function run(check) {
  const stamp = path.join(stampDir, check.name.replace(" ", "-"));
  const changed = Math.max(...check.sources.map((s) => newestChange(path.join(root, s))));
  const passed = fs.existsSync(stamp) ? Number(fs.readFileSync(stamp, "utf8")) : 0;
  if (!all && changed <= passed) return null;

  return new Promise((resolve) => {
    let output = "";
    const child = spawn(check.command, check.args, { cwd: path.join(root, check.cwd), shell: check.shell ?? false });
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("error", (e) => resolve({ ...check, ok: false, output: String(e) }));
    child.on("close", (code) => {
      if (code === 0) {
        fs.mkdirSync(stampDir, { recursive: true });
        fs.writeFileSync(stamp, String(changed));
      }
      resolve({ ...check, ok: code === 0, output });
    });
  });
}

let input = {};
if (!all) {
  try {
    input = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch {}
}
// One forced retry only, so an unfixable failure cannot keep burning tokens.
if (input.stop_hook_active) process.exit(0);

const results = (await Promise.all(checks.map(run))).filter(Boolean);
const failed = results.filter((r) => !r.ok);
if (all) for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}`);
for (const r of failed) {
  console.error(`${r.name} failed:\n${r.output.trim().split("\n").slice(-40).join("\n")}`);
}
if (failed.length) {
  console.error("Fix this if your changes caused it. Otherwise tell the user it was already failing.");
  process.exit(2);
}
