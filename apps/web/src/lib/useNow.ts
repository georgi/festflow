import { useEffect, useState } from "react";

export function useNow(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, intervalMs);

    return () => {
      window.clearInterval(id);
    };
  }, [intervalMs]);

  return now;
}

export function minutesSinceIso(ts: string, now: number): number {
  const ms = now - new Date(ts).getTime();
  return Math.max(0, Math.floor(ms / 60_000));
}
