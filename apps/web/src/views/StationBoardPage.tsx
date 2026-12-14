import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiGet, apiPatch } from "../api/client";
import type { Order, OrderLineStatus } from "../api/types";
import { useRealtime } from "../api/useRealtime";
import { minutesSinceIso, useNow } from "@/lib/useNow";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { PageShell } from "@/components/layout/PageShell";
import { AlertCircle } from "lucide-react";

type BoardStationType = "KITCHEN" | "BAR";

const BOARD_ENTITIES = new Set(["order", "orderLine", "menuItem", "station"]);

export function StationBoardPage({ stationType }: { stationType: BoardStationType }) {
  const { t } = useTranslation();
  const now = useNow();
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const i18nPrefix = stationType === "KITCHEN" ? "kitchen" : "bar";

  const refresh = useCallback(async () => {
    try {
      setError(null);
      setOrders(await apiGet<Order[]>(`/api/board?stationType=${stationType}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [stationType]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const realtimeStatus = useRealtime((ev) => {
    if (BOARD_ENTITIES.has(ev.entity)) {
      void refresh();
    }
  });

  async function setLineStatus(lineId: string, status: OrderLineStatus) {
    try {
      await apiPatch(`/api/order-lines/${lineId}/status`, { status });
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <PageShell
      title={t(`${i18nPrefix}.title`)}
      subtitle={t(`${i18nPrefix}.subtitle`)}
      actions={
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Badge variant="secondary" className="text-[10px] uppercase tracking-wide">
            {t(`realtime.${realtimeStatus}`)}
          </Badge>
          <span>{t("stationBoard.activeCount", { count: orders?.length ?? 0 })}</span>
        </div>
      }
    >
      <div className="grid gap-3 md:grid-cols-2">
        {error ? (
          <Alert variant="destructive" className="md:col-span-2">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {!orders ? (
          <>
            <Card>
              <CardHeader>
                <Skeleton className="h-6 w-32" />
              </CardHeader>
              <CardContent className="space-y-3">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-10 w-full" />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <Skeleton className="h-6 w-32" />
              </CardHeader>
              <CardContent className="space-y-3">
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-10 w-full" />
              </CardContent>
            </Card>
          </>
        ) : orders.length === 0 ? (
          <div className="text-sm text-muted-foreground">
            {t(`${i18nPrefix}.noPendingOrders`)}
          </div>
        ) : (
          orders.map((order) => {
            // Calculate priority: oldest orders and large orders get highlighted
            const waitMinutes = minutesSinceIso(order.createdAt, now);
            const totalItems = order.lines.reduce((sum, l) => sum + l.qty, 0);
            const isPriority = waitMinutes >= 10 || totalItems >= 5;
            const ticketId = order.id.slice(-6).toUpperCase();

            return (
              <Card key={order.id} className={isPriority ? "ring-2 ring-orange-500 ring-offset-2" : ""}>
                <CardHeader className="flex-row items-start justify-between space-y-0">
                  <div>
                    <CardTitle className="text-lg flex items-center gap-2">
                      {t("stationBoard.ticket", { id: ticketId })}
                      {isPriority ? (
                        <Badge variant="destructive" className="text-xs">
                          {t("stationBoard.priority")}
                        </Badge>
                      ) : null}
                    </CardTitle>
                    <div className="text-xs text-muted-foreground">
                      {t("stationBoard.waiter")}: {order.createdByName}
                    </div>
                  </div>
                  <Badge variant={waitMinutes >= 10 ? "destructive" : "secondary"} className="text-xs">
                    {t("common.minutesShort", { count: waitMinutes })}
                  </Badge>
                </CardHeader>
                <CardContent>
                  <ul className="space-y-2">
                    {order.lines.map((l) => (
                      <li key={l.id} className="rounded-xl border bg-muted/40 p-3">
                        <div className="flex items-center justify-between gap-3">
                          <div className="font-medium">
                            {l.qty}× {l.menuItem?.name ?? l.menuItemId}
                          </div>
                          <Badge variant="outline" className="text-xs">
                            {t(`orderLineStatus.${l.status}`)}
                          </Badge>
                        </div>
                        {l.note ? (
                          <div className="mt-1 text-xs text-muted-foreground">
                            {t("stationBoard.note")}: {l.note}
                          </div>
                        ) : null}
                        <div className="mt-3 flex gap-2">
                          <Button size="sm" variant="secondary" onClick={() => void setLineStatus(l.id, "IN_PROGRESS")}>
                            {t("stationBoard.inProgress")}
                          </Button>
                          <Button size="sm" onClick={() => void setLineStatus(l.id, "DONE")}>
                            {t("stationBoard.markDone")}
                          </Button>
                          <Button size="sm" variant="secondary" onClick={() => void setLineStatus(l.id, "OPEN")}>
                            {t("stationBoard.undo")}
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
            );
          })
        )}
      </div>
    </PageShell>
  );
}
