import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const isWin = process.platform === "win32";
const venvDir = path.join(process.cwd(), "venv");
const venvPyWin = path.join(venvDir, "Scripts", "python.exe");
const venvPyUnix = path.join(venvDir, "bin", "python");

let pythonBin = isWin ? venvPyWin : venvPyUnix;

if (!fs.existsSync(pythonBin)) {
  pythonBin = "python";
}

const child = spawn(
  pythonBin,
  ["-m", "uvicorn", "app.main:app", "--reload", "--host", "127.0.0.1", "--port", "8000"],
  {
    stdio: "inherit",
    shell: false,
  }
);

child.on("exit", (code) => {
  process.exit(code || 0);
});
