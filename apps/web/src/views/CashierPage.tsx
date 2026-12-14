import { useCallback, useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { apiGet, apiPatch } from "../api/client";
import type { Me, Order, OrderLine } from "../api/types";
import { useRealtime } from "../api/useRealtime";
import { formatPrice } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { PageShell } from "@/components/layout/PageShell";
import { AlertCircle, ClipboardList } from "lucide-react";

const CASHIER_ENTITIES = new Set(["order", "orderLine", "table", "menuItem"]);

function getLineUnitPriceCents(line: OrderLine): number {
  return line.unitPriceCents ?? line.menuItem?.priceCents ?? 0;
}

function calculateOrderTotal(lines: OrderLine[]): number {
  return lines.reduce((sum, line) => {
    if (line.status === "CANCELED") return sum;
    return sum + line.qty * getLineUnitPriceCents(line);
  }, 0);
}

export function CashierPage() {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;

  const [me, setMe] = useState<Me["user"] | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [processingId, setProcessingId] = useState<string | null>(null);

  const fetchOrders = useCallback(async () => {
    try {
      const data = await apiGet<Order[]>("/api/orders?status=OPEN,DONE");
      const unpaidOrders = data.filter((o) => o.paymentStatus === "UNPAID" || !o.paymentStatus);
      setOrders(unpaidOrders);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const [ordersData, meData] = await Promise.all([
        apiGet<Order[]>("/api/orders?status=OPEN,DONE"),
        apiGet<Me>("/api/auth/me")
      ]);
      const unpaidOrders = ordersData.filter((o) => o.paymentStatus === "UNPAID" || !o.paymentStatus);
      setOrders(unpaidOrders);
      setMe(meData.user);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const realtimeStatus = useRealtime((ev) => {
    if (CASHIER_ENTITIES.has(ev.entity)) {
      void fetchOrders();
    }
  });

  const handleMarkPaid = async (orderId: string) => {
    setProcessingId(orderId);
    try {
      setError(null);
      await apiPatch<Order>(`/api/orders/${orderId}/pay`, {});
      await fetchOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProcessingId(null);
    }
  };

  return (
    <PageShell
      title={t("cashier.title")}
      subtitle={t("cashier.subtitle")}
      actions={
        <>
          {me?.roles.includes("WAITER") ? (
            <Link to="/waiter">
              <Button size="sm" variant="outline" className="gap-1">
                <ClipboardList className="h-4 w-4" />
                {t("cashier.openWaiter")}
              </Button>
            </Link>
          ) : null}
          <Badge variant="secondary" className="text-[10px] uppercase tracking-wide">
            {t(`realtime.${realtimeStatus}`)}
          </Badge>
          <Button size="sm" variant="secondary" onClick={() => void fetchOrders()}>
            {t("cashier.refresh")}
          </Button>
        </>
      }
    >
      {error ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {loading ? (
        <div className="flex items-center justify-center p-8">
          <p className="text-muted-foreground">{t("cashier.loading")}</p>
        </div>
      ) : orders.length === 0 ? (
        <div className="rounded-lg border border-border bg-card p-8 text-center">
          <p className="text-lg text-muted-foreground">{t("cashier.noUnpaidOrders")}</p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {orders.map((order) => {
            const total = calculateOrderTotal(order.lines);
            const activeLines = order.lines.filter((l) => l.status !== "CANCELED");

            return (
              <Card key={order.id} className="flex flex-col">
                <div className="flex items-center justify-between border-b border-border p-4">
                  <div>
                    <span className="text-lg font-semibold">
                      {order.table?.name ?? order.tableId ?? ""}
                    </span>
                    <span className="ml-2 text-sm text-muted-foreground">
                      {t("cashier.byWaiter", { name: order.createdByName })}
                    </span>
                  </div>
                  <div className="text-right">
                    <span
                      className={`inline-block rounded px-2 py-1 text-xs font-medium ${
                        order.status === "DONE"
                          ? "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200"
                          : "bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200"
                      }`}
                    >
                      {order.status === "DONE" ? t("cashier.ready") : t("cashier.inProgress")}
                    </span>
                  </div>
                </div>

                <div className="flex-1 p-4">
                  <ul className="space-y-2">
                    {activeLines.map((line) => (
                      <li key={line.id} className="flex justify-between text-sm">
                        <span>
                          {line.qty}× {line.menuItem?.name ?? line.menuItemId}
                          {line.note ? (
                            <span className="ml-1 text-muted-foreground">({line.note})</span>
                          ) : null}
                        </span>
                        <span className="font-medium">
                          {formatPrice(line.qty * getLineUnitPriceCents(line), locale)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="border-t border-border p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-lg font-semibold">{t("cashier.total")}</span>
                    <span className="text-xl font-bold">{formatPrice(total, locale)}</span>
                  </div>
                  <Button
                    className="w-full"
                    size="lg"
                    onClick={() => void handleMarkPaid(order.id)}
                    disabled={processingId === order.id}
                  >
                    {processingId === order.id ? t("cashier.processing") : t("cashier.markAsPaid")}
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </PageShell>
  );
}
