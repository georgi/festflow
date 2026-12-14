import { useEffect, useRef, useState } from "react";

export type RealtimeChangeEvent = {
  type: "db.change";
  ts: number;
  entity: string;
  id?: string;
};

export type RealtimeEvent =
  | { type: "hello"; ts: number }
  | RealtimeChangeEvent;

export type RealtimeStatus = "connecting" | "live" | "reconnecting" | "offline";

export function useRealtime(
  onChange?: (event: RealtimeChangeEvent) => void,
  debounceMs = 150
): RealtimeStatus {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [status, setStatus] = useState<RealtimeStatus>("connecting");

  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let retryTimer: number | null = null;
    let debounceTimer: number | null = null;
    const pendingByEntity = new Map<string, RealtimeChangeEvent>();

    const flushPending = () => {
      debounceTimer = null;
      if (!active) return;
      const events = Array.from(pendingByEntity.values());
      pendingByEntity.clear();
      for (const event of events) {
        onChangeRef.current?.(event);
      }
    };

    const connect = () => {
      if (!active) return;
      setStatus((prev) => (prev === "offline" ? "reconnecting" : "connecting"));
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${protocol}//${window.location.host}/ws`;
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        if (!active) return;
        setStatus("live");
      };

      ws.onclose = () => {
        if (!active) return;
        setStatus("reconnecting");
        retryTimer = window.setTimeout(connect, 1200);
      };

      ws.onerror = () => {
        if (!active) return;
        setStatus("reconnecting");
        // Ensure we actually reconnect if the socket fails without a close event.
        ws?.close();
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as RealtimeEvent;
          if (msg.type === "db.change") {
            pendingByEntity.set(msg.entity, msg);
            if (debounceTimer !== null) {
              window.clearTimeout(debounceTimer);
            }
            debounceTimer = window.setTimeout(flushPending, debounceMs);
          }
        } catch {
          // ignore malformed messages
        }
      };
    };

    connect();

    return () => {
      active = false;
      setStatus("offline");
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      pendingByEntity.clear();
      ws?.close();
    };
  }, [debounceMs]);

  return status;
}
