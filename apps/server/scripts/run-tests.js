#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, "..");
const testDir = path.join(serverDir, "test");

function discoverTestFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) {
    return results;
  }

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...discoverTestFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      results.push(fullPath);
    }
  }

  return results.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function resolveTsxCliPath() {
  const serverRequire = createRequire(path.join(serverDir, "package.json"));
  const tsxPkgPath = serverRequire.resolve("tsx/package.json");
  const tsxPkg = JSON.parse(fs.readFileSync(tsxPkgPath, "utf-8"));
  const binRel = typeof tsxPkg.bin === "string" ? tsxPkg.bin : tsxPkg.bin?.tsx;
  if (!binRel) {
    throw new Error(`Unable to locate tsx CLI entrypoint in ${tsxPkgPath}`);
  }
  const cliPath = path.resolve(path.dirname(tsxPkgPath), binRel);
  if (!fs.existsSync(cliPath)) {
    throw new Error(`tsx CLI entrypoint not found at ${cliPath}`);
  }
  return cliPath;
}

const extraArgs = process.argv.slice(2);
const testFiles = discoverTestFiles(testDir);

if (testFiles.length === 0) {
  console.error(`No *.test.ts files found under ${testDir}`);
  process.exit(1);
}

const tsxCliPath = resolveTsxCliPath();
const result = spawnSync(
  process.execPath,
  [tsxCliPath, "--test", ...extraArgs, ...testFiles],
  {
    cwd: serverDir,
    stdio: "inherit",
    env: process.env,
  }
);

if (result.error) {
  console.error(result.error);
  process.exit(1);
}

process.exit(result.status ?? (result.signal ? 1 : 0));
