const { app, BrowserWindow, dialog, utilityProcess } = require("electron");
const path = require("path");
const http = require("http");
const fs = require("fs");
const { ensureSessionSecret, bootstrapDatabase } = require("./bootstrap");

let mainWindow = null;
let serverProcess = null;
let serverStartPromise = null;

const PORT = Number(process.env.PORT || "3000");
const SERVER_URL = `http://127.0.0.1:${PORT}`;
const HEALTH_URL = `${SERVER_URL}/api/health`;
const MAX_STDERR_LINES = 20;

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
  if (serverProcess) {
    return;
  }
  if (serverStartPromise) {
    return serverStartPromise;
  }

  serverStartPromise = (async () => {
    const serverRoot = getServerRoot();
    const serverEntry = resolveServerEntry(serverRoot);

    // Database and session secret stored in user data directory for persistence
    const userDataDir = app.getPath("userData");
    const dbPath = path.join(userDataDir, "festflow.db");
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
      PORT: PORT.toString(),
      DATABASE_URL: `file:${dbPath}`,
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
        waitForServer(HEALTH_URL, {
          timeout: 30000,
          signal: abortController.signal,
        }),
        earlyExitPromise,
      ]);
    } catch (err) {
      abortController.abort();
      child.removeListener("exit", onEarlyExit);
      if (serverProcess === child) {
        stopServer();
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
  })();

  try {
    await serverStartPromise;
  } finally {
    serverStartPromise = null;
  }
}

function stopServer() {
  if (serverProcess) {
    try {
      serverProcess.kill();
    } catch {
      // ignore
    }
    serverProcess = null;
  }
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

  mainWindow.loadURL(SERVER_URL);

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

async function ensureServerAndOpenWindow() {
  if (!serverProcess) {
    console.log("Starting FestFlow server...");
    await startServer();
    console.log("Server started successfully");
  }
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
}

app.whenReady().then(async () => {
  try {
    await ensureServerAndOpenWindow();
  } catch (err) {
    console.error("Failed to start server:", err);
    await dialog.showMessageBox({
      type: "error",
      title: "FestFlow Error",
      message: "Failed to start the server",
      detail: err.message || String(err),
    });
    app.quit();
    return;
  }

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      try {
        await ensureServerAndOpenWindow();
      } catch (err) {
        console.error("Failed to restart server on activate:", err);
        await dialog.showMessageBox({
          type: "error",
          title: "FestFlow Error",
          message: "Failed to start the server",
          detail: err.message || String(err),
        });
      }
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    stopServer();
    app.quit();
  }
});

app.on("before-quit", () => {
  stopServer();
});
