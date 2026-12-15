import http from "node:http";
import path from "node:path";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import { fileURLToPath } from "node:url";
import express from "express";
import "dotenv/config";
import { createApiRouter } from "./api/router";
import { errorHandler } from "./lib/http";
import { createRealtimeServer } from "./realtime";
import type { RealtimeEvent } from "./realtime";

export type CreateAppOptions = {
  broadcast?: (event: RealtimeEvent) => void;
  webDistDir?: string;
  getPort?: () => number | undefined;
};

export function createApp(options?: CreateAppOptions) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  app.use(
    "/api",
    createApiRouter({
      broadcast: options?.broadcast ?? (() => {}),
      ...(options?.getPort ? { getPort: options.getPort } : {})
    })
  );

  if (options?.webDistDir) {
    const distDir = options.webDistDir;
    const indexHtmlPath = path.resolve(distDir, "index.html");
    app.use(express.static(distDir));
    app.get("*", (_req, res, next) => {
      res.sendFile(indexHtmlPath, (err) => {
        if (err) next(err);
      });
    });
  }

  app.use(errorHandler);
  return app;
}

export type CreateServerOptions = {
  mode?: "api" | "dev" | "production";
  webDistDir?: string;
  heartbeatIntervalMs?: number;
};

export async function createServer(options?: CreateServerOptions) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  const server = http.createServer(app);
  const realtime = createRealtimeServer(
    server,
    options?.heartbeatIntervalMs !== undefined
      ? { heartbeatIntervalMs: options.heartbeatIntervalMs }
      : undefined
  );

  const getPort = () => {
    const addr = server.address();
    if (addr && typeof addr === "object" && typeof addr.port === "number" && addr.port > 0) {
      return addr.port;
    }
    return undefined;
  };

  app.use("/api", createApiRouter({ broadcast: realtime.broadcast, getPort }));

  const mode = options?.mode ?? "api";
  const serverDir = path.dirname(fileURLToPath(import.meta.url));
  let viteServer: { close: () => Promise<void> } | null = null;

  if (mode === "dev") {
    const webRoot = path.resolve(serverDir, "../../web");
    const vite = await (await import("vite")).createServer({
      root: webRoot,
      server: { middlewareMode: true },
      appType: "custom"
    });
    viteServer = vite;

    app.use(vite.middlewares);

    app.use("*", async (req, res, next) => {
      try {
        const url = req.originalUrl;
        const indexHtmlPath = path.resolve(webRoot, "index.html");
        let html = await fs.readFile(indexHtmlPath, "utf-8");
        html = await vite.transformIndexHtml(url, html);
        res.status(200).setHeader("Content-Type", "text/html").end(html);
      } catch (err) {
        vite.ssrFixStacktrace(err as Error);
        next(err);
      }
    });
  } else if (mode === "production") {
    const distDir = options?.webDistDir ?? path.resolve(serverDir, "../../web/dist");
    const indexHtmlPath = path.resolve(distDir, "index.html");
    app.use(express.static(distDir));
    app.get("*", (_req, res, next) => {
      res.sendFile(indexHtmlPath, (err) => {
        if (err) next(err);
      });
    });
  }

  app.use(errorHandler);

  async function close() {
    await realtime.close();
    if (viteServer) {
      await viteServer.close();
    }
    if (server.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
  }

  return { app, server, realtime, close };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fsSync.realpathSync(entry) === fsSync.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  }
}

async function main() {
  const port = Number(process.env.PORT ?? "3000");
  const mode = process.env.NODE_ENV === "production" ? "production" : "dev";
  const { server, realtime } = await createServer({ mode });

  server.on("error", (err) => {
    const anyErr = err as NodeJS.ErrnoException;
    if (anyErr.code === "EADDRINUSE") {
      console.error(
        `Port ${port} is already in use. Set PORT=3001 (or stop the other process) and retry.`
      );
    } else {
      console.error(err);
    }
    process.exit(1);
  });

  server.listen(port, "0.0.0.0", () => {
    console.log(`FestFlow listening on http://0.0.0.0:${port} (${realtime.clientsCount()} ws clients)`);
  });
}

if (isMainModule()) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
