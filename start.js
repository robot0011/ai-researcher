import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
const envPath = path.join(rootDir, ".env");

async function main() {
  if (!fs.existsSync(envPath)) {
    console.warn("[start] .env not found in root. Copying from .env.example...");
    const examplePath = path.join(rootDir, ".env.example");
    if (fs.existsSync(examplePath)) {
      fs.copyFileSync(examplePath, envPath);
    }
  }

  console.log("[start] Running in local zero-Docker mode (SQLite/local DB, embedded Qdrant & KuzuDB).");
  console.log("[start] Starting Backend + Frontend via Turborepo...");
  const turboBin = path.join(
    rootDir,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "turbo.exe" : "turbo"
  );

  const turboCmd = fs.existsSync(turboBin) ? turboBin : "bunx";
  const turboArgs = fs.existsSync(turboBin) ? ["dev"] : ["turbo", "dev"];

  const devProc = spawn(turboCmd, turboArgs, {
    cwd: rootDir,
    stdio: "inherit",
    shell: false,
  });

  const shutdown = () => {
    if (!devProc.killed) {
      devProc.kill("SIGINT");
    }
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  devProc.on("exit", (code) => {
    process.exit(code ?? 0);
  });
}

main().catch((err) => {
  console.error(`[start] Failed: ${err.message}`);
  process.exit(1);
});
