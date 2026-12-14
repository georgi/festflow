import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
export const ELECTRON_OUT_DIR = path.join(REPO_ROOT, "apps", "electron", "out");
export const ARTIFACTS_DIR = path.join(REPO_ROOT, "apps", "electron", "e2e-artifacts");

/**
 * Resolve the real packaged Electron executable from ELECTRON_APP_PATH or
 * auto-discover it under apps/electron/out/ for the current platform/arch.
 */
export function resolvePackagedExecutable() {
  if (process.env.ELECTRON_APP_PATH) {
    const resolved = path.resolve(process.env.ELECTRON_APP_PATH);
    if (!fs.existsSync(resolved)) {
      throw new Error(
        `ELECTRON_APP_PATH points to a missing executable: ${resolved}`
      );
    }
    return resolved;
  }

  const candidates = [];

  if (process.platform === "win32") {
    candidates.push(path.join(ELECTRON_OUT_DIR, "win-unpacked", "FestFlow.exe"));
  } else if (process.platform === "darwin") {
    if (process.arch === "arm64") {
      candidates.push(
        path.join(
          ELECTRON_OUT_DIR,
          "mac-arm64",
          "FestFlow.app",
          "Contents",
          "MacOS",
          "FestFlow"
        ),
        path.join(
          ELECTRON_OUT_DIR,
          "mac",
          "FestFlow.app",
          "Contents",
          "MacOS",
          "FestFlow"
        ),
        path.join(
          ELECTRON_OUT_DIR,
          "mac-universal",
          "FestFlow.app",
          "Contents",
          "MacOS",
          "FestFlow"
        )
      );
    } else {
      candidates.push(
        path.join(
          ELECTRON_OUT_DIR,
          "mac",
          "FestFlow.app",
          "Contents",
          "MacOS",
          "FestFlow"
        ),
        path.join(
          ELECTRON_OUT_DIR,
          "mac-arm64",
          "FestFlow.app",
          "Contents",
          "MacOS",
          "FestFlow"
        ),
        path.join(
          ELECTRON_OUT_DIR,
          "mac-universal",
          "FestFlow.app",
          "Contents",
          "MacOS",
          "FestFlow"
        )
      );
    }
  } else {
    candidates.push(
      path.join(ELECTRON_OUT_DIR, "linux-unpacked", "festflow"),
      path.join(ELECTRON_OUT_DIR, "linux-unpacked", "FestFlow")
    );
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Could not find packaged FestFlow Electron executable.\n` +
      `Checked:\n${candidates.map((c) => `  - ${c}`).join("\n")}\n` +
      `Build the app first or set ELECTRON_APP_PATH to the executable path.`
  );
}

/**
 * Allocate an ephemeral free TCP port on 127.0.0.1.
 */
export function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Failed to determine ephemeral port")));
        return;
      }
      const { port } = address;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

/**
 * Create a fresh isolated userData directory in the OS temp folder.
 */
export function createTempUserDataDir(prefix = "festflow-e2e-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * Recursively delete a directory with retries to handle brief Windows file locks.
 */
export async function removeDirSafe(dirPath, { retries = 10, delayMs = 250 } = {}) {
  if (!dirPath || !fs.existsSync(dirPath)) return;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      if (attempt === retries) {
        console.warn(
          `[e2e] Warning: failed to remove temp dir ${dirPath}: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
        return;
      }
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

/**
 * Check whether anything is currently accepting TCP connections on 127.0.0.1:<port>.
 */
export function isPortListening(port, host = "127.0.0.1", timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

/**
 * Poll until 127.0.0.1:<port> stops accepting connections.
 */
export async function waitForPortClosed(
  port,
  { timeoutMs = 15000, intervalMs = 200 } = {}
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const listening = await isPortListening(port);
    if (!listening) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `Expected embedded server on 127.0.0.1:${port} to shut down, but port is still listening after ${timeoutMs}ms`
  );
}

/**
 * Perform a GET /api/health request against the embedded server.
 */
export function fetchHealth(port, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/api/health",
        headers: { Accept: "application/json" },
        timeout: timeoutMs,
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => {
          let body = raw;
          try {
            body = JSON.parse(raw);
          } catch {
            // Keep raw text if not valid JSON
          }
          resolve({ status: res.statusCode ?? 0, body });
        });
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Health check timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
  });
}

/**
 * Ensure the renderer uses English i18n strings regardless of OS/runner locale.
 */
export async function ensureEnglishLocale(page) {
  const current = await page.evaluate(() => {
    try {
      return window.localStorage.getItem("i18nextLng") || "";
    } catch {
      return "";
    }
  });

  if (!current.toLowerCase().startsWith("en")) {
    await page.evaluate(() => {
      window.localStorage.setItem("i18nextLng", "en");
    });
    await page.reload({ waitUntil: "load" });
  }
}

function sanitizeFileSegment(name) {
  return String(name || "e2e")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "e2e";
}

function appendLines(target, chunk) {
  const text = String(chunk);
  for (const line of text.split(/\r?\n/)) {
    if (line.length > 0) {
      target.push(line);
    }
  }
}

/**
 * Launch the real packaged Electron binary with an isolated FESTFLOW_USER_DATA_DIR
 * and ephemeral PORT, wait for the first BrowserWindow to load the embedded server,
 * and capture stdout/stderr/console/page errors.
 */
export async function launchPackagedApp(options = {}) {
  const executablePath = options.executablePath
    ? path.resolve(options.executablePath)
    : resolvePackagedExecutable();
  const port = options.port ?? (await getFreePort());
  const ownsUserDataDir = !options.userDataDir;
  const userDataDir = options.userDataDir ?? createTempUserDataDir();
  const timeoutMs = options.timeoutMs ?? 60000;
  const serverUrl = `http://127.0.0.1:${port}`;

  fs.mkdirSync(userDataDir, { recursive: true });

  const launchEnv = {
    ...process.env,
    PORT: String(port),
    FESTFLOW_USER_DATA_DIR: userDataDir,
    FESTFLOW_NO_DIALOG: "1",
    CI: "true",
  };
  delete launchEnv.ELECTRON_RUN_AS_NODE;

  const stdout = [];
  const stderr = [];
  const consoleErrors = [];
  const pageErrors = [];

  console.log(
    `[e2e] Launching packaged Electron app: ${executablePath} (port=${port}, userDataDir=${userDataDir})`
  );

  const electronApp = await electron.launch({
    executablePath,
    env: launchEnv,
    timeout: timeoutMs,
  });

  const proc = electronApp.process();
  let exited = false;
  let exitInfo = null;
  let onPrematureExit = null;

  const prematureExitPromise = new Promise((_, reject) => {
    onPrematureExit = (code, signal) => {
      exited = true;
      exitInfo = { code, signal };
      const stderrText = stderr.slice(-40).join("\n");
      const stdoutText = stdout.slice(-40).join("\n");
      reject(
        new Error(
          `Electron app exited prematurely before window was ready (code=${code}, signal=${signal}).\n` +
            `--- stderr ---\n${stderrText || "(empty)"}\n` +
            `--- stdout ---\n${stdoutText || "(empty)"}`
        )
      );
    };
  });

  if (proc) {
    proc.stdout?.on("data", (chunk) => appendLines(stdout, chunk));
    proc.stderr?.on("data", (chunk) => appendLines(stderr, chunk));
    proc.once("exit", (code, signal) => {
      if (onPrematureExit) {
        onPrematureExit(code, signal);
      } else {
        exited = true;
        exitInfo = { code, signal };
      }
    });
  }

  let window;
  try {
    window = await Promise.race([
      electronApp.firstWindow({ timeout: timeoutMs }),
      prematureExitPromise,
    ]);
    // Window opened; disarm premature-exit rejection
    onPrematureExit = null;
  } catch (err) {
    onPrematureExit = null;
    try {
      fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const logPath = path.join(ARTIFACTS_DIR, `launch-failure-${stamp}.log`);
      fs.writeFileSync(
        logPath,
        [
          `Timestamp: ${new Date().toISOString()}`,
          `Executable: ${executablePath}`,
          `Server URL: ${serverUrl}`,
          `UserDataDir: ${userDataDir}`,
          `Process Exit: ${exitInfo ? JSON.stringify(exitInfo) : "running"}`,
          "",
          "=== Error ===",
          err instanceof Error ? err.stack || err.message : String(err),
          "",
          "=== Electron Stderr ===",
          stderr.length > 0 ? stderr.join("\n") : "(none)",
          "",
          "=== Electron Stdout ===",
          stdout.length > 0 ? stdout.join("\n") : "(none)",
          "",
        ].join("\n"),
        "utf8"
      );
      console.error(`[e2e] Saved launch failure diagnostics: ${logPath}`);
    } catch {
      // ignore artifact write errors
    }
    try {
      await electronApp.close();
    } catch {
      // ignore close failure after launch crash
    }
    throw err;
  }

  window.on("console", (msg) => {
    if (msg.type() === "error") {
      const loc = msg.location();
      consoleErrors.push({
        text: msg.text(),
        url: loc?.url || "",
      });
    }
  });

  window.on("pageerror", (err) => {
    pageErrors.push(err instanceof Error ? err.stack || err.message : String(err));
  });

  let closed = false;

  async function saveFailureArtifacts(testName, error) {
    fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const base = `${sanitizeFileSegment(testName)}-${stamp}`;
    const screenshotPath = path.join(ARTIFACTS_DIR, `${base}.png`);
    const logPath = path.join(ARTIFACTS_DIR, `${base}.log`);

    let currentUrl = "(unavailable)";
    try {
      if (!window.isClosed()) {
        currentUrl = window.url();
        await window.screenshot({
          path: screenshotPath,
          fullPage: true,
          timeout: 10000,
        });
        console.error(`[e2e] Saved failure screenshot: ${screenshotPath}`);
      }
    } catch (shotErr) {
      console.error(
        `[e2e] Could not capture screenshot: ${
          shotErr instanceof Error ? shotErr.message : String(shotErr)
        }`
      );
    }

    const logContent = [
      `Test: ${testName}`,
      `Timestamp: ${new Date().toISOString()}`,
      `Executable: ${executablePath}`,
      `Server URL: ${serverUrl}`,
      `UserDataDir: ${userDataDir}`,
      `Page URL: ${currentUrl}`,
      `Process Exit: ${exitInfo ? JSON.stringify(exitInfo) : "running"}`,
      "",
      "=== Error ===",
      error instanceof Error ? error.stack || error.message : String(error),
      "",
      "=== Page Errors ===",
      pageErrors.length > 0 ? pageErrors.join("\n---\n") : "(none)",
      "",
      "=== Console Errors ===",
      consoleErrors.length > 0
        ? consoleErrors.map((e) => `${e.text}${e.url ? ` [${e.url}]` : ""}`).join("\n")
        : "(none)",
      "",
      "=== Electron Stderr ===",
      stderr.length > 0 ? stderr.join("\n") : "(none)",
      "",
      "=== Electron Stdout ===",
      stdout.length > 0 ? stdout.join("\n") : "(none)",
      "",
    ].join("\n");

    fs.writeFileSync(logPath, logContent, "utf8");
    console.error(`[e2e] Saved failure diagnostics: ${logPath}`);
    return { screenshotPath, logPath };
  }

  async function close({ verifyPortClosed = true, timeoutMs: closeTimeoutMs = 15000 } = {}) {
    if (closed) return;
    closed = true;

    let closeError = null;
    if (!exited) {
      let closeTimer = null;
      try {
        await Promise.race([
          electronApp.close(),
          new Promise((_, reject) => {
            closeTimer = setTimeout(
              () =>
                reject(
                  new Error(
                    `Electron app did not close within ${closeTimeoutMs}ms`
                  )
                ),
              closeTimeoutMs
            );
            closeTimer.unref?.();
          }),
        ]);
      } catch (err) {
        closeError = err;
        try {
          proc?.kill("SIGKILL");
        } catch {
          // ignore
        }
      } finally {
        if (closeTimer) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
      }
    }

    if (verifyPortClosed) {
      await waitForPortClosed(port);
    }

    if (closeError) {
      throw closeError;
    }
  }

  // Wait for mainWindow.loadURL(SERVER_URL) to finish loading
  try {
    await window.waitForURL((url) => url.href.startsWith(serverUrl), {
      timeout: timeoutMs,
    });
    await window.waitForLoadState("load", { timeout: timeoutMs });
  } catch (err) {
    await saveFailureArtifacts("launch-load-timeout", err);
    try {
      await close({ verifyPortClosed: false });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }

  function getUnexpectedConsoleErrors(ignoreFn = () => false) {
    return consoleErrors.filter((entry) => !ignoreFn(entry));
  }

  return {
    electronApp,
    window,
    port,
    serverUrl,
    userDataDir,
    ownsUserDataDir,
    executablePath,
    stdout,
    stderr,
    consoleErrors,
    pageErrors,
    getUnexpectedConsoleErrors,
    saveFailureArtifacts,
    close,
  };
}
