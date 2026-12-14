const { app, BrowserWindow, dialog, utilityProcess } = require("electron");
const { execFile } = require("node:child_process");
const path = require("node:path");
const http = require("node:http");
const net = require("node:net");
const fs = require("node:fs");
const { ensureSessionSecret, bootstrapDatabase } = require("./bootstrap");

// Allow CI / E2E tests to isolate persistent DB and session.secret before Chromium initializes userData.
const customUserDataDir = process.env.FESTFLOW_USER_DATA_DIR?.trim();
if (customUserDataDir) {
  const resolvedUserDataDir = path.resolve(customUserDataDir);
  fs.mkdirSync(resolvedUserDataDir, { recursive: true });
  app.setPath("userData", resolvedUserDataDir);
}

let mainWindow = null;
let serverProcess = null;
let serverStartPromise = null;
let serverStopPromise = null;
let resolvedPort = null;
let isQuitting = false;

const MAX_STDERR_LINES = 20;
const STOP_ESCALATE_MS = 2000;
const STOP_TIMEOUT_MS = 3500;

function isDialogSuppressed() {
  return process.env.CI === "true" || process.env.FESTFLOW_NO_DIALOG === "1";
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "0.0.0.0", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close((err) => {
        if (err) {
          reject(err);
        } else if (!port) {
          reject(new Error("Failed to allocate a free TCP port"));
        } else {
          resolve(port);
        }
      });
    });
  });
}

async function resolveServerPort() {
  const rawPort = process.env.PORT?.trim();
  if (!rawPort) {
    return 3000;
  }

  const parsed = Number(rawPort);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid PORT environment variable: "${rawPort}"`);
  }

  if (parsed === 0) {
    return findFreePort();
  }

  return parsed;
}

function getServerUrl() {
  if (resolvedPort === null) {
    throw new Error("Server port has not been resolved yet");
  }
  return `http://127.0.0.1:${resolvedPort}`;
}

function formatDatabaseUrl(dbPath) {
  const resolved = path.resolve(dbPath);
  // @prisma/adapter-better-sqlite3 strips only the leading `file:` prefix (`url.replace(/^file:/, "")`)
  // and passes the remainder directly to better-sqlite3's `new Database(dbPath)` without URL decoding.
  // Do NOT use `pathToFileURL()` (which prepends `///` and percent-encodes spaces, breaking Windows paths).
  if (process.platform === "win32" && !resolved.startsWith("\\\\")) {
    return `file:${resolved.replace(/\\/g, "/")}`;
  }
  return `file:${resolved}`;
}

function getServerRoot() {
  // Packaged: <resources>/app/server
  // Dev: <repo>/apps/server
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "app", "server");
  }
  return path.join(__dirname, "..", "server");
}

function resolveServerEntry(serverRoot) {
  const candidates = [
    path.join(serverRoot, "dist", "index.js"),
    path.join(serverRoot, "index.js"),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  throw new Error(
    `Server entry not found. Looked for: ${candidates.join(", ")}`
  );
}

function waitForServer(url, { timeout = 30000, interval = 200, signal } = {}) {
  return new Promise((resolve, reject) => {
    const startTime = Date.now();
    let settled = false;
    let retryTimer = null;
    let activeReq = null;

    function cleanup() {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      if (activeReq) {
        activeReq.destroy();
        activeReq = null;
      }
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    }

    function finish(fn, value) {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    }

    function onAbort() {
      finish(
        reject,
        signal.reason instanceof Error
          ? signal.reason
          : new Error("Server readiness check aborted")
      );
    }

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    function retry() {
      if (settled) return;
      if (Date.now() - startTime >= timeout) {
        finish(reject, new Error("Server failed to start within timeout"));
      } else {
        retryTimer = setTimeout(check, interval);
      }
    }

    function check() {
      if (settled) return;
      activeReq = http.get(url, (res) => {
        res.resume();
        activeReq = null;
        if (res.statusCode === 200) {
          finish(resolve);
        } else {
          retry();
        }
      });

      activeReq.setTimeout(2000, () => {
        activeReq?.destroy();
      });

      activeReq.on("error", () => {
        activeReq = null;
        retry();
      });
    }

    check();
  });
}

async function startServer() {
  if (serverStartPromise) {
    return serverStartPromise;
  }
  if (serverProcess) {
    return;
  }

  console.log("Starting FestFlow server...");
  serverStartPromise = (async () => {
    const port = await resolveServerPort();
    resolvedPort = port;
    const serverUrl = getServerUrl();
    const healthUrl = `${serverUrl}/api/health`;

    const serverRoot = getServerRoot();
    const serverEntry = resolveServerEntry(serverRoot);

    // Database and session secret stored in user data directory for persistence
    const userDataDir = app.getPath("userData");
    const dbPath = path.resolve(userDataDir, "festflow.db");
    const sessionSecret = ensureSessionSecret(userDataDir);

    // Ensure SQLite schema is up-to-date and seeded on fresh installs
    const dbResult = bootstrapDatabase({ dbPath, serverRoot });
    if (dbResult.appliedMigrations.length > 0) {
      console.log(`Applied migrations: ${dbResult.appliedMigrations.join(", ")}`);
    }
    if (dbResult.seeded) {
      console.log("Seeded initial default data (default Admin PIN: 0000)");
    }

    const env = {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      DATABASE_URL: formatDatabaseUrl(dbPath),
      SESSION_SECRET: sessionSecret,
      COOKIE_SECURE: "false",
    };

    const recentStderr = [];

    const child = utilityProcess.fork(serverEntry, [], {
      env,
      cwd: serverRoot,
      stdio: "pipe",
    });
    serverProcess = child;

    child.stdout?.on("data", (data) => {
      console.log(`[Server] ${data.toString().trim()}`);
    });

    child.stderr?.on("data", (data) => {
      const text = data.toString().trim();
      if (text) {
        console.error(`[Server Error] ${text}`);
        for (const line of text.split(/\r?\n/)) {
          recentStderr.push(line);
          if (recentStderr.length > MAX_STDERR_LINES) {
            recentStderr.shift();
          }
        }
      }
    });

    const abortController = new AbortController();
    let earlyExitReject = null;

    const earlyExitPromise = new Promise((_, reject) => {
      earlyExitReject = reject;
    });

    const onEarlyExit = (code) => {
      console.log(`Server exited with code ${code}`);
      if (serverProcess === child) {
        serverProcess = null;
      }
      const stderrSummary =
        recentStderr.length > 0
          ? `\n\nServer stderr:\n${recentStderr.join("\n")}`
          : "";
      const err = new Error(
        `Server exited prematurely with code ${code}${stderrSummary}`
      );
      abortController.abort(err);
      earlyExitReject(err);
    };

    child.once("exit", onEarlyExit);

    try {
      await Promise.race([
        waitForServer(healthUrl, {
          timeout: 30000,
          signal: abortController.signal,
        }),
        earlyExitPromise,
      ]);
    } catch (err) {
      abortController.abort();
      child.removeListener("exit", onEarlyExit);
      if (serverProcess === child) {
        await stopServer();
      }
      if (
        err instanceof Error &&
        recentStderr.length > 0 &&
        !err.message.includes("Server stderr:")
      ) {
        throw new Error(
          `${err.message}\n\nServer stderr:\n${recentStderr.join("\n")}`
        );
      }
      throw err;
    }

    child.removeListener("exit", onEarlyExit);
    child.once("exit", (code) => {
      console.log(`Server exited with code ${code}`);
      if (serverProcess === child) {
        serverProcess = null;
      }
    });

    console.log(`Server started successfully on ${serverUrl}`);
  })();

  try {
    await serverStartPromise;
  } finally {
    serverStartPromise = null;
  }
}

function forceKillPid(pid) {
  if (!pid) return;
  try {
    if (process.platform === "win32") {
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {
        // Ignore taskkill errors when the process has already exited
      });
    } else {
      process.kill(pid, "SIGKILL");
    }
  } catch {
    // Ignore ESRCH / already-exited errors
  }
}

function stopServerSync() {
  const child = serverProcess;
  serverProcess = null;
  if (!child) return;

  const pid = child.pid;
  try {
    child.kill();
  } catch {
    // Ignore
  }
  if (pid && process.platform === "win32") {
    forceKillPid(pid);
  }
}

function stopServer() {
  if (serverStopPromise) {
    return serverStopPromise;
  }

  const child = serverProcess;
  if (!child) {
    return Promise.resolve();
  }

  serverStopPromise = new Promise((resolve) => {
    let settled = false;
    let escalateTimer = null;
    let timeoutTimer = null;

    const cleanup = () => {
      if (escalateTimer) {
        clearTimeout(escalateTimer);
        escalateTimer = null;
      }
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      child.removeListener("exit", onExit);
      child.removeListener("spawn", onSpawn);
    };

    const done = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (serverProcess === child) {
        serverProcess = null;
      }
      resolve();
    };

    const onExit = () => {
      done();
    };

    const onSpawn = () => {
      try {
        child.kill();
      } catch {
        // Ignore
      }
    };

    child.once("exit", onExit);
    if (child.pid === undefined) {
      child.once("spawn", onSpawn);
    }

    let killInitiated = false;
    try {
      killInitiated = child.kill();
    } catch {
      killInitiated = false;
    }

    if (!killInitiated && child.pid !== undefined) {
      // Process may already have exited; verify before waiting
      try {
        process.kill(child.pid, 0);
      } catch {
        done();
        return;
      }
    }

    escalateTimer = setTimeout(() => {
      if (!settled && child.pid) {
        forceKillPid(child.pid);
      }
    }, STOP_ESCALATE_MS);

    timeoutTimer = setTimeout(() => {
      done();
    }, STOP_TIMEOUT_MS);
  }).finally(() => {
    serverStopPromise = null;
  });

  return serverStopPromise;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  mainWindow.loadURL(getServerUrl());

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

async function ensureServerAndOpenWindow() {
  await startServer();
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
}

async function handleStartupError(contextMessage, err, { exitOnSuppress = true } = {}) {
  console.error(`${contextMessage}:`, err);
  if (isDialogSuppressed()) {
    await stopServer();
    if (exitOnSuppress) {
      app.exit(1);
    }
    return;
  }
  await dialog.showMessageBox({
    type: "error",
    title: "FestFlow Error",
    message: "Failed to start the server",
    detail: err instanceof Error ? err.message : String(err),
  });
  if (exitOnSuppress) {
    app.quit();
  }
}

if (isDialogSuppressed()) {
  process.on("uncaughtException", (err) => {
    console.error("Uncaught exception in Electron main process:", err);
    stopServerSync();
    app.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection in Electron main process:", reason);
    stopServerSync();
    app.exit(1);
  });
}

function handleTerminationSignal(signal) {
  console.log(`Received ${signal}, shutting down FestFlow...`);
  if (isQuitting) return;
  isQuitting = true;
  stopServer().finally(() => {
    app.exit(0);
  });
}

process.once("SIGTERM", () => handleTerminationSignal("SIGTERM"));
process.once("SIGINT", () => handleTerminationSignal("SIGINT"));

app.whenReady().then(async () => {
  try {
    await ensureServerAndOpenWindow();
  } catch (err) {
    if (isQuitting) return;
    await handleStartupError("Failed to start server", err, { exitOnSuppress: true });
    return;
  }

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0 && !isQuitting) {
      try {
        await ensureServerAndOpenWindow();
      } catch (err) {
        if (isQuitting) return;
        await handleStartupError("Failed to restart server on activate", err, {
          exitOnSuppress: true,
        });
      }
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", (event) => {
  if (isQuitting) {
    return;
  }
  if (serverProcess || serverStopPromise) {
    event.preventDefault();
    isQuitting = true;
    stopServer().finally(() => {
      app.quit();
    });
  } else {
    isQuitting = true;
  }
});

app.on("will-quit", () => {
  stopServerSync();
});
