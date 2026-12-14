import type http from "node:http";
import { WebSocketServer } from "ws";
import type WebSocket from "ws";
import { prisma } from "./db";
import { readSessionUser } from "./auth/session";

export type RealtimeEvent =
  | { type: "hello"; ts: number }
  | { type: "db.change"; ts: number; entity: string; id?: string };

const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;

export function createRealtimeServer(
  server: http.Server,
  opts?: { heartbeatIntervalMs?: number }
) {
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<WebSocket>();
  const alive = new WeakMap<WebSocket, boolean>();
  const heartbeatIntervalMs = opts?.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;

  server.on("upgrade", (req, socket, head) => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (pathname !== "/ws") {
      return;
    }

    socket.on("error", () => {
      socket.destroy();
    });

    void (async () => {
      try {
        const session = readSessionUser(req);
        if (!session) {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }

        const user = await prisma.user.findUnique({
          where: { id: session.id },
          select: { id: true, active: true }
        });
        if (!user || !user.active) {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }

        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit("connection", ws, req);
        });
      } catch (err) {
        console.error("WebSocket upgrade auth error:", err);
        socket.write("HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n");
        socket.destroy();
      }
    })();
  });

  wss.on("connection", (socket) => {
    clients.add(socket);
    alive.set(socket, true);

    socket.on("pong", () => {
      alive.set(socket, true);
    });

    socket.on("error", (err) => {
      console.error("WebSocket client error:", err);
      clients.delete(socket);
    });

    socket.on("close", () => {
      clients.delete(socket);
    });

    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify({ type: "hello", ts: Date.now() } satisfies RealtimeEvent), (err) => {
        if (err) {
          clients.delete(socket);
        }
      });
    }
  });

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (alive.get(client) === false) {
        clients.delete(client);
        client.terminate();
        continue;
      }
      alive.set(client, false);
      try {
        client.ping();
      } catch {
        clients.delete(client);
        client.terminate();
      }
    }
  }, heartbeatIntervalMs);
  heartbeat.unref?.();

  const stopHeartbeat = () => {
    clearInterval(heartbeat);
  };

  wss.on("close", stopHeartbeat);
  server.on("close", stopHeartbeat);

  function broadcast(event: RealtimeEvent) {
    const message = JSON.stringify(event);
    for (const client of clients) {
      if (client.readyState === client.OPEN) {
        client.send(message, (err) => {
          if (err) {
            clients.delete(client);
          }
        });
      }
    }
  }

  function close(): Promise<void> {
    stopHeartbeat();
    for (const client of clients) {
      client.terminate();
    }
    clients.clear();
    return new Promise((resolve, reject) => {
      wss.close((err) => (err ? reject(err) : resolve()));
    });
  }

  return { broadcast, clientsCount: () => clients.size, close };
}
