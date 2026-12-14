import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { apiGet, apiPatch, apiPost } from "../api/client";
import type { Bootstrap, Me, MenuCategory, MenuItem, Order } from "../api/types";
import { useRealtime } from "../api/useRealtime";
import { minutesSinceIso, useNow } from "@/lib/useNow";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { PageShell } from "@/components/layout/PageShell";
import { Section } from "@/components/layout/Section";
import { AlertCircle, CheckCircle2, Search, Wallet } from "lucide-react";

type CartLine = { menuItemId: string; qty: number; note?: string };

const BOOTSTRAP_ENTITIES = new Set(["table", "station", "menuCategory", "menuItem"]);
const ORDER_ENTITIES = new Set(["order", "orderLine"]);

export function WaiterPage() {
  const { t } = useTranslation();
  const now = useNow();
  const [me, setMe] = useState<Me["user"] | null>(null);
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [orderSuccess, setOrderSuccess] = useState(false);
  const [showSendDialog, setShowSendDialog] = useState(false);
  const [menuSearch, setMenuSearch] = useState("");
  const successTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (successTimerRef.current !== null) {
        window.clearTimeout(successTimerRef.current);
      }
    };
  }, []);

  const refreshBootstrap = useCallback(async () => {
    try {
      setError(null);
      setBootstrap(await apiGet<Bootstrap>("/api/bootstrap"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const refreshOrders = useCallback(async () => {
    try {
      setError(null);
      setOrders(await apiGet<Order[]>("/api/orders?status=OPEN,DONE&mine=1"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      setError(null);
      const [b, o, meRes] = await Promise.all([
        apiGet<Bootstrap>("/api/bootstrap"),
        apiGet<Order[]>("/api/orders?status=OPEN,DONE&mine=1"),
        apiGet<Me>("/api/auth/me")
      ]);
      setBootstrap(b);
      setOrders(o);
      setMe(meRes.user);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const realtimeStatus = useRealtime((ev) => {
    if (ORDER_ENTITIES.has(ev.entity)) {
      void refreshOrders();
    } else if (BOOTSTRAP_ENTITIES.has(ev.entity)) {
      void refreshBootstrap();
    }
  });

  const categories = useMemo(() => {
    if (!bootstrap) return [];
    return [...bootstrap.categories]
      .filter((c) => c.active)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }, [bootstrap]);

  const itemsByCategory = useMemo(() => {
    const map = new Map<string, MenuItem[]>();
    if (!bootstrap) return map;
    const searchLower = menuSearch.toLowerCase().trim();
    for (const item of bootstrap.items) {
      if (!item.active) continue;
      if (item.soldOut) continue;
      if (searchLower && !item.name.toLowerCase().includes(searchLower)) continue;
      const list = map.get(item.categoryId) ?? [];
      list.push(item);
      map.set(item.categoryId, list);
    }
    for (const [key, list] of map.entries()) {
      map.set(
        key,
        [...list].sort((a, b) => a.name.localeCompare(b.name))
      );
    }
    return map;
  }, [bootstrap, menuSearch]);

  const myOpenOrders = useMemo(() => {
    if (!orders) return [];
    return [...orders].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }, [orders]);

  const totalCartQty = useMemo(
    () => cart.reduce((sum, l) => sum + l.qty, 0),
    [cart]
  );

  // Selected table name for header display
  const selectedTableName = useMemo(() => {
    if (!selectedTableId || !bootstrap) return null;
    return bootstrap.tables.find((t) => t.id === selectedTableId)?.name ?? null;
  }, [selectedTableId, bootstrap]);

  async function sendOrder() {
    if (!selectedTableId) return;
    if (cart.length === 0) return;
    if (sending) return; // Prevent double-submits
    if (successTimerRef.current !== null) {
      window.clearTimeout(successTimerRef.current);
      successTimerRef.current = null;
    }
    setShowSendDialog(false);
    setSending(true);
    setError(null);
    setOrderSuccess(false);
    try {
      await apiPost<Order>("/api/orders", {
        tableId: selectedTableId,
        lines: cart
      });
      setCart([]);
      setOrderSuccess(true);
      successTimerRef.current = window.setTimeout(() => {
        setOrderSuccess(false);
        successTimerRef.current = null;
      }, 3000);
      await refreshOrders();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  }

  return (
    <PageShell
      title={selectedTableName ? `${t("waiter.title")} · ${selectedTableName}` : t("waiter.title")}
      subtitle={t("waiter.subtitle")}
      actions={
        <>
          {me?.roles.includes("CASHIER") ? (
            <Link to="/cashier">
              <Button size="sm" variant="outline" className="gap-1">
                <Wallet className="h-4 w-4" />
                {t("waiter.openCashier")}
              </Button>
            </Link>
          ) : null}
          <Badge variant="secondary" className="text-[10px] uppercase tracking-wide">
            {t(`realtime.${realtimeStatus}`)}
          </Badge>
          <Button size="sm" variant="secondary" onClick={() => void refresh()}>
            {t("waiter.refresh")}
          </Button>
        </>
      }
    >
      <Section
        withDivider={false}
        title={t("waiter.tablesAndOrders")}
        subtitle={t("waiter.tablesAndOrdersSubtitle")}
      >
        <div className="grid gap-6 md:grid-cols-2">
          {error ? (
            <Alert variant="destructive" className="md:col-span-2">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="text-xl">{t("waiter.selectTable")}</CardTitle>
              <Badge variant="outline" className="text-[10px] uppercase tracking-wide">
                {t("waiter.tapToStart")}
              </Badge>
            </CardHeader>
            <CardContent>
              <div className="mt-3 grid grid-cols-2 gap-2">
                {(bootstrap?.tables ?? [])
                  .filter((table) => table.active)
                  .map((table) => (
                    <Button
                      key={table.id}
                      variant={selectedTableId === table.id ? "default" : "secondary"}
                      className="h-auto items-start px-4 py-3 text-left"
                      type="button"
                      onClick={() => setSelectedTableId(table.id)}
                    >
                      <div className="font-medium">{table.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {selectedTableId === table.id ? t("waiter.selected") : t("waiter.tapToStart")}
                      </div>
                    </Button>
                  ))}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="text-xl">{t("waiter.myOrders")}</CardTitle>
              <div className="text-xs text-muted-foreground">{me?.name ?? ""}</div>
            </CardHeader>
            <CardContent className="space-y-3">
              {myOpenOrders.length === 0 ? (
                <div className="text-sm text-muted-foreground">{t("waiter.noOrders")}</div>
              ) : (
                myOpenOrders.map((o) => (
                  <div
                    key={o.id}
                    className={`rounded-xl border p-3 ${o.status === "DONE" ? "border-success/50 bg-success/10" : "bg-muted/40"}`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">
                          {o.table?.name ?? o.tableId ?? ""}
                        </span>
                        {o.status === "DONE" ? (
                          <Badge variant="secondary" className="bg-success text-success-foreground text-[10px] uppercase">
                            {t("waiter.readyToServe")}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {t("common.minutesShort", { count: minutesSinceIso(o.createdAt, now) })}
                      </div>
                    </div>
                    <ul className="mt-2 space-y-1 text-sm text-foreground">
                      {o.lines.map((l) => (
                        <li key={l.id} className="flex items-start justify-between gap-3">
                          <div>
                            <span className="font-medium">
                              {l.qty}× {l.menuItem?.name ?? l.menuItemId}
                            </span>
                            {l.note ? (
                              <div className="text-xs text-muted-foreground">
                                {t("waiter.note")}: {l.note}
                              </div>
                            ) : null}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {t(`orderLineStatus.${l.status}`)}
                          </div>
                        </li>
                      ))}
                    </ul>
                    {o.status === "OPEN" ? (
                      <div className="mt-3 flex justify-end">
                        <Button
                          size="sm"
                          variant="secondary"
                          type="button"
                          onClick={async () => {
                            const ok = window.confirm(t("waiter.cancelOrderConfirm"));
                            if (!ok) return;
                            try {
                              await apiPatch(`/api/orders/${o.id}/cancel`, { reason: "canceled by waiter" });
                              await refreshOrders();
                            } catch (e) {
                              setError(e instanceof Error ? e.message : String(e));
                            }
                          }}
                        >
                          {t("waiter.cancelOrder")}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </Section>

      <Section title={t("waiter.menu")} subtitle={t("waiter.menuSubtitle")}>
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0 gap-4">
            <CardTitle className="text-xl">{t("waiter.menu")}</CardTitle>
            <div className="relative flex-1 max-w-xs">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="pl-9"
                placeholder={t("waiter.searchMenu")}
                value={menuSearch}
                onChange={(e) => setMenuSearch(e.target.value)}
              />
            </div>
          </CardHeader>
          <CardContent className="grid gap-4 md:grid-cols-3">
            <div className="md:col-span-2 grid gap-4 md:grid-cols-2">
              {categories.map((c: MenuCategory) => (
                <div key={c.id} className="rounded-xl border bg-muted/40 p-3">
                  <div className="font-medium">{c.name}</div>
                  <div className="mt-2 grid gap-2">
                    {(itemsByCategory.get(c.id) ?? []).map((item) => (
                      <Button
                        key={item.id}
                        variant="secondary"
                        className="h-auto items-start px-4 py-3 text-left"
                        type="button"
                        onClick={() => {
                          setCart((prev) => {
                            const existingIdx = prev.findIndex(
                              (l) => l.menuItemId === item.id && !l.note
                            );
                            if (existingIdx !== -1) {
                              return prev.map((l, i) =>
                                i === existingIdx ? { ...l, qty: l.qty + 1 } : l
                              );
                            }
                            return [...prev, { menuItemId: item.id, qty: 1 }];
                          });
                        }}
                      >
                        <div className="font-medium">{item.name}</div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {t("waiter.station")}: {item.station?.name ?? item.stationId}
                        </div>
                      </Button>
                    ))}
                    {(itemsByCategory.get(c.id) ?? []).length === 0 ? (
                      <div className="text-sm text-muted-foreground">{t("waiter.noItems")}</div>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>

            <aside className="rounded-xl border bg-muted/40 p-3">
              <div className="flex items-center justify-between">
                <div className="font-medium">{t("waiter.cart")}</div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setCart([])}
                  disabled={cart.length === 0}
                >
                  {t("waiter.clear")}
                </Button>
              </div>
              <div className="mt-2 text-xs text-muted-foreground">
                {t("waiter.table")}: {selectedTableId ? (selectedTableName ?? selectedTableId) : "—"}
              </div>

              <ul className="mt-3 space-y-2">
                {cart.map((l, idx) => {
                  const item = bootstrap?.items.find((i) => i.id === l.menuItemId);
                  return (
                    <li key={`${l.menuItemId}-${idx}`} className="rounded-xl border bg-background/60 p-3">
                      <div className="font-medium">{item?.name ?? l.menuItemId}</div>
                      <div className="mt-2 flex items-center gap-2">
                        <Button
                          size="icon"
                          variant="secondary"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, qty: Math.max(1, x.qty - 1) } : x))
                            )
                          }
                        >
                          −
                        </Button>
                        <div className="min-w-10 text-center text-sm">{l.qty}</div>
                        <Button
                          size="icon"
                          variant="secondary"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, qty: x.qty + 1 } : x))
                            )
                          }
                        >
                          +
                        </Button>
                        <Button
                          className="ml-auto"
                          size="sm"
                          variant="secondary"
                          onClick={() => setCart((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          {t("waiter.remove")}
                        </Button>
                      </div>
                      <Textarea
                        className="mt-2"
                        placeholder={t("waiter.notePlaceholder")}
                        value={l.note ?? ""}
                        onChange={(e) => {
                          const note = e.target.value;
                          setCart((prev) =>
                            prev.map((x, i) => {
                              if (i !== idx) return x;
                              if (note) {
                                return { ...x, note };
                              }
                              const { note: _removed, ...rest } = x;
                              return rest;
                            })
                          );
                        }}
                      />
                    </li>
                  );
                })}
                {cart.length === 0 ? (
                  <div className="text-sm text-muted-foreground">{t("waiter.cartEmpty")}</div>
                ) : null}
              </ul>

              {orderSuccess ? (
                <Alert variant="success" className="mt-4">
                  <CheckCircle2 className="h-4 w-4" />
                  <AlertDescription>{t("waiter.orderSent")}</AlertDescription>
                </Alert>
              ) : null}

              <Button
                className="mt-4 w-full"
                type="button"
                disabled={!selectedTableId || cart.length === 0 || sending}
                onClick={() => setShowSendDialog(true)}
              >
                {sending ? t("waiter.sendingOrder") : t("waiter.sendOrder")}
              </Button>
            </aside>
          </CardContent>
        </Card>
      </Section>

      <Dialog open={showSendDialog} onOpenChange={setShowSendDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("waiter.sendOrderConfirmTitle")}</DialogTitle>
            <DialogDescription>
              {t("waiter.sendOrderConfirmDescription", { count: totalCartQty })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setShowSendDialog(false)}>
              {t("common.cancel")}
            </Button>
            <Button onClick={() => void sendOrder()}>
              {t("waiter.sendOrder")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
