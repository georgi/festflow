import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  Check,
  Copy,
  Maximize2,
  Printer,
  QrCode as QrCodeIcon,
  RefreshCw,
  Wifi,
  WifiOff
} from "lucide-react";
import { QrCode } from "@/components/QrCode";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { NetworkAddress, NetworkInfo } from "@/api/types";

type NetworkInfoState = {
  data: NetworkInfo | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  selected: NetworkAddress | null;
  selectedAddress: string | null;
  setSelectedAddress: (address: string) => void;
  refresh: () => Promise<void>;
};

function pickDefaultAddress(
  urls: NetworkAddress[],
  currentAddress: string | null
): string | null {
  if (urls.length === 0) return null;

  if (currentAddress && urls.some((entry) => entry.address === currentAddress)) {
    return currentAddress;
  }

  if (typeof window !== "undefined") {
    const currentHost = window.location.hostname;
    const hostMatch = urls.find((entry) => entry.address === currentHost);
    if (hostMatch) return hostMatch.address;
  }

  const preferred = urls.find((entry) => entry.isPreferred);
  if (preferred) return preferred.address;

  return urls[0]?.address ?? null;
}

export function useNetworkInfo(enabled = true): NetworkInfoState {
  const { t } = useTranslation();
  const [data, setData] = useState<NetworkInfo | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedAddress, setSelectedAddress] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fetchNetworkInfo = useCallback(
    async (isManualRefresh: boolean) => {
      if (isManualRefresh || hasLoadedRef.current) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const res = await fetch("/api/network-info", {
          headers: { Accept: "application/json" },
          cache: "no-store"
        });
        if (!res.ok) {
          throw new Error(t("connect.loadError"));
        }
        const payload = (await res.json()) as NetworkInfo;
        if (!mountedRef.current) return;

        const urls = Array.isArray(payload.urls) ? payload.urls : [];
        const normalized: NetworkInfo = {
          port: payload.port,
          hostname: payload.hostname,
          primaryUrl: payload.primaryUrl ?? null,
          primaryLoginUrl: payload.primaryLoginUrl ?? null,
          urls
        };

        hasLoadedRef.current = true;
        setData(normalized);
        setSelectedAddress((prev) => pickDefaultAddress(urls, prev));
      } catch (err) {
        if (!mountedRef.current) return;
        setError(err instanceof Error && err.message ? err.message : t("connect.loadError"));
      } finally {
        if (mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [t]
  );

  useEffect(() => {
    if (!enabled) return;
    void fetchNetworkInfo(false);
  }, [enabled, fetchNetworkInfo]);

  const selected = useMemo(() => {
    const urls = data?.urls ?? [];
    if (urls.length === 0) return null;
    if (selectedAddress) {
      const exact = urls.find((entry) => entry.address === selectedAddress);
      if (exact) return exact;
    }
    return urls.find((entry) => entry.isPreferred) ?? urls[0] ?? null;
  }, [data, selectedAddress]);

  const refresh = useCallback(async () => {
    await fetchNetworkInfo(true);
  }, [fetchNetworkInfo]);

  return {
    data,
    loading,
    refreshing,
    error,
    selected,
    selectedAddress,
    setSelectedAddress,
    refresh
  };
}

function useCopyToClipboard() {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const copy = useCallback(async (text: string) => {
    let success = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(text);
        success = true;
      }
    } catch {
      success = false;
    }

    if (!success) {
      try {
        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.top = "-9999px";
        textarea.style.left = "-9999px";
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        success = document.execCommand("copy");
        document.body.removeChild(textarea);
      } catch {
        success = false;
      }
    }

    if (success) {
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 2000);
    }
  }, []);

  return { copied, copy };
}

function formatInterfaceLabel(
  item: NetworkAddress,
  wifiLabel: string,
  ethernetLabel: string
): string {
  const raw = item.interfaceName.trim();
  let friendly = raw;
  if (/^(wi-?fi|wlan\d*|wlp\w*|wlx\w*|airport|en0)$/i.test(raw)) {
    friendly = wifiLabel;
  } else if (/^(eth\d*|enp\w*|eno\w*|ens\w*|ethernet.*)$/i.test(raw)) {
    friendly = ethernetLabel;
  }
  return friendly ? `${friendly} · ${item.address}` : item.address;
}

function getLocalFallbackUrl(port?: number): string {
  if (typeof port === "number" && port > 0) {
    return `http://localhost:${port}`;
  }
  if (typeof window !== "undefined" && window.location.origin) {
    return window.location.origin;
  }
  return "http://localhost:3000";
}

function InterfaceSelector({
  urls,
  selectedAddress,
  onSelect,
  className
}: {
  urls: NetworkAddress[];
  selectedAddress: string | null;
  onSelect: (address: string) => void;
  className?: string;
}) {
  const { t } = useTranslation();

  if (urls.length <= 1) return null;

  return (
    <div
      role="radiogroup"
      aria-label={t("connect.networkLabel")}
      className={cn("flex flex-wrap gap-1.5", className)}
    >
      {urls.map((item) => {
        const isSelected = item.address === selectedAddress;
        const label = formatInterfaceLabel(
          item,
          t("connect.interfaceWifi"),
          t("connect.interfaceEthernet")
        );
        return (
          <button
            key={`${item.interfaceName}-${item.address}`}
            type="button"
            role="radio"
            aria-checked={isSelected}
            onClick={() => onSelect(item.address)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-mono transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
              isSelected
                ? "border-primary/50 bg-primary/10 text-foreground font-medium"
                : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
            )}
          >
            <Wifi className={cn("h-3 w-3 shrink-0", isSelected ? "text-primary" : "text-muted-foreground")} aria-hidden="true" />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}

function OnboardingSteps({ size = "sm" }: { size?: "sm" | "lg" }) {
  const { t } = useTranslation();
  const steps = [t("connect.step1"), t("connect.step2"), t("connect.step3")];

  return (
    <ol className={cn("space-y-2", size === "lg" && "space-y-2.5")}>
      {steps.map((text, index) => (
        <li
          key={index}
          className={cn(
            "flex items-center gap-2.5 text-foreground",
            size === "sm" ? "text-xs sm:text-sm" : "text-sm sm:text-base"
          )}
        >
          <span
            className={cn(
              "inline-flex shrink-0 items-center justify-center rounded-full bg-primary/10 font-semibold tabular-nums text-primary",
              size === "sm" ? "h-5 w-5 text-xs" : "h-6 w-6 text-xs sm:text-sm"
            )}
          >
            {index + 1}
          </span>
          <span>{text}</span>
        </li>
      ))}
    </ol>
  );
}

function OfflineNotice({
  port,
  testId
}: {
  port: number | undefined;
  testId: string;
}) {
  const { t } = useTranslation();
  const localUrl = getLocalFallbackUrl(port);

  return (
    <div
      data-testid={testId}
      className="flex flex-col items-center rounded-xl border border-dashed border-border bg-muted/40 px-4 py-6 text-center"
    >
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-background border border-border text-muted-foreground">
        <WifiOff className="h-5 w-5" aria-hidden="true" />
      </div>
      <div className="text-sm font-semibold text-foreground">
        {t("connect.offlineTitle")}
      </div>
      <p className="mt-1 max-w-[34ch] text-xs leading-relaxed text-muted-foreground">
        {t("connect.offlineDescription")}
      </p>
      <p className="mt-3 rounded-md bg-background px-2.5 py-1.5 font-mono text-xs text-muted-foreground border border-border/70">
        {t("connect.offlineLocalNote", { url: localUrl })}
      </p>
    </div>
  );
}

export function ConnectDevicesDialog({
  open,
  onOpenChange,
  networkState
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  networkState?: NetworkInfoState;
}) {
  const { t } = useTranslation();
  const internalState = useNetworkInfo(open && !networkState);
  const state = networkState ?? internalState;
  const { copied, copy } = useCopyToClipboard();

  useEffect(() => {
    if (open) {
      document.body.dataset.qrPrintOpen = "true";
    } else {
      delete document.body.dataset.qrPrintOpen;
    }
    return () => {
      delete document.body.dataset.qrPrintOpen;
    };
  }, [open]);

  const urls = state.data?.urls ?? [];
  const selected = state.selected;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="connect-devices-dialog"
        className="qr-print-dialog max-w-md sm:max-w-lg max-h-[92dvh] overflow-y-auto"
      >
        <DialogHeader className="qr-no-print">
          <DialogTitle className="flex items-center gap-2">
            <QrCodeIcon className="h-5 w-5 text-primary" aria-hidden="true" />
            <span>{t("connect.dialogTitle")}</span>
          </DialogTitle>
          <DialogDescription>{t("connect.dialogSubtitle")}</DialogDescription>
        </DialogHeader>

        {state.loading ? (
          <div className="space-y-4 py-2">
            <div className="flex justify-center">
              <Skeleton className="h-[272px] w-[272px] rounded-xl" />
            </div>
            <Skeleton className="h-10 w-full rounded-lg" />
            <div className="space-y-2">
              <Skeleton className="h-5 w-3/4" />
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-5 w-4/5" />
            </div>
          </div>
        ) : state.error ? (
          <div className="space-y-4 py-2">
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{state.error}</AlertDescription>
            </Alert>
            <Button variant="outline" onClick={() => void state.refresh()} disabled={state.refreshing}>
              <RefreshCw className={cn("h-4 w-4", state.refreshing && "animate-spin")} />
              {t("connect.retry")}
            </Button>
          </div>
        ) : !selected ? (
          <div className="space-y-4 py-1">
            <OfflineNotice port={state.data?.port} testId="connect-devices-dialog-offline" />
          </div>
        ) : (
          <div className="qr-print-sheet space-y-5">
            <div className="qr-print-only hidden text-center space-y-1">
              <div className="text-3xl font-bold tracking-tight text-slate-900">
                {t("app.title")}
              </div>
              <div className="text-base font-medium text-slate-600">
                {t("connect.printSubtitle")}
              </div>
            </div>

            <InterfaceSelector
              urls={urls}
              selectedAddress={selected.address}
              onSelect={state.setSelectedAddress}
              className="qr-no-print justify-center"
            />

            <div className="flex justify-center">
              <div className="rounded-xl border border-border bg-white p-3.5 shadow-sm">
                <QrCode
                  value={selected.loginUrl}
                  size={272}
                  label={t("connect.qrAlt", { url: selected.loginUrl })}
                  testId="qr-code-dialog-svg"
                />
              </div>
            </div>

            <div className="rounded-lg border border-border/80 bg-muted/50 px-4 py-2.5 text-center font-mono text-base sm:text-lg font-semibold tracking-tight text-foreground break-all select-all">
              {selected.loginUrl}
            </div>

            <div className="rounded-lg border border-border/70 bg-card px-4 py-3.5">
              <OnboardingSteps size="lg" />
            </div>
          </div>
        )}

        <div className="qr-no-print flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
          <div className="flex items-center gap-2">
            {selected ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copy(selected.loginUrl)}
              >
                {copied ? (
                  <>
                    <Check className="h-4 w-4 text-primary" />
                    <span>{t("connect.copied")}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" />
                    <span>{t("connect.copyUrl")}</span>
                  </>
                )}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void state.refresh()}
              disabled={state.refreshing}
            >
              <RefreshCw className={cn("h-4 w-4", state.refreshing && "animate-spin")} />
              <span>{t("connect.refresh")}</span>
            </Button>
          </div>

          <Button
            type="button"
            size="sm"
            disabled={!selected}
            onClick={() => window.print()}
          >
            <Printer className="h-4 w-4" />
            <span>{t("connect.printSheet")}</span>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ConnectDevicesCard() {
  const { t } = useTranslation();
  const network = useNetworkInfo(true);
  const { copied, copy } = useCopyToClipboard();
  const [dialogOpen, setDialogOpen] = useState(false);

  const urls = network.data?.urls ?? [];
  const selected = network.selected;

  return (
    <>
      <section
        data-testid="connect-devices-card"
        aria-labelledby="connect-devices-heading"
        className="rounded-xl border border-border bg-card p-5 shadow-sm"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <QrCodeIcon className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="connect-devices-heading"
                className="text-base font-semibold tracking-tight text-foreground"
              >
                {t("connect.cardTitle")}
              </h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t("connect.cardSubtitle")}
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => void network.refresh()}
            disabled={network.loading || network.refreshing}
            aria-label={t("connect.refresh")}
            title={t("connect.refresh")}
            className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
          >
            <RefreshCw
              className={cn("h-4 w-4", network.refreshing && "animate-spin")}
              aria-hidden="true"
            />
          </Button>
        </div>

        <div className="mt-4 space-y-4">
          {network.loading ? (
            <div className="space-y-4" aria-busy="true">
              <div className="flex justify-center">
                <Skeleton className="h-[208px] w-[208px] rounded-xl" />
              </div>
              <Skeleton className="h-9 w-full rounded-lg" />
              <div className="grid grid-cols-2 gap-2">
                <Skeleton className="h-9 w-full rounded-md" />
                <Skeleton className="h-9 w-full rounded-md" />
              </div>
            </div>
          ) : network.error ? (
            <div className="space-y-3">
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{network.error}</AlertDescription>
              </Alert>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void network.refresh()}
                  disabled={network.refreshing}
                >
                  <RefreshCw className={cn("h-4 w-4", network.refreshing && "animate-spin")} />
                  <span>{t("connect.retry")}</span>
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="open-connect-dialog"
                  onClick={() => setDialogOpen(true)}
                >
                  <Maximize2 className="h-4 w-4" />
                  <span>{t("connect.enlargePrint")}</span>
                </Button>
              </div>
            </div>
          ) : !selected ? (
            <div className="space-y-3">
              <OfflineNotice port={network.data?.port} testId="connect-devices-offline" />
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void network.refresh()}
                  disabled={network.refreshing}
                >
                  <RefreshCw className={cn("h-4 w-4", network.refreshing && "animate-spin")} />
                  <span>{t("connect.refresh")}</span>
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="open-connect-dialog"
                  onClick={() => setDialogOpen(true)}
                >
                  <Maximize2 className="h-4 w-4" />
                  <span>{t("connect.enlargePrint")}</span>
                </Button>
              </div>
            </div>
          ) : (
            <>
              <InterfaceSelector
                urls={urls}
                selectedAddress={selected.address}
                onSelect={network.setSelectedAddress}
              />

              <div className="flex justify-center">
                <div className="rounded-xl border border-border bg-white p-3 shadow-sm">
                  <QrCode
                    value={selected.loginUrl}
                    size={184}
                    label={t("connect.qrAlt", { url: selected.loginUrl })}
                    testId="qr-code-svg"
                  />
                </div>
              </div>

              <div
                data-testid="connect-login-url"
                className="rounded-lg border border-border/70 bg-muted/50 px-3 py-2 text-center font-mono text-xs sm:text-sm font-medium text-foreground break-all select-all"
              >
                {selected.loginUrl}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void copy(selected.loginUrl)}
                >
                  {copied ? (
                    <>
                      <Check className="h-4 w-4 text-primary" />
                      <span>{t("connect.copied")}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4" />
                      <span>{t("connect.copyUrl")}</span>
                    </>
                  )}
                </Button>

                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  data-testid="open-connect-dialog"
                  onClick={() => setDialogOpen(true)}
                >
                  <Maximize2 className="h-4 w-4" />
                  <span>{t("connect.enlargePrint")}</span>
                </Button>
              </div>

              <div className="border-t border-border/70 pt-3.5">
                <OnboardingSteps size="sm" />
              </div>
            </>
          )}
        </div>
      </section>

      <ConnectDevicesDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        networkState={network}
      />
    </>
  );
}

export function ConnectDevicesButton({
  variant = "header"
}: {
  variant?: "header" | "icon";
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <>
      {variant === "icon" ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={() => setOpen(true)}
          aria-label={t("connect.cardTitle")}
          title={t("connect.cardTitle")}
          className="h-8 w-8 text-muted-foreground hover:text-foreground"
        >
          <QrCodeIcon className="h-4 w-4" aria-hidden="true" />
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setOpen(true)}
          aria-label={t("connect.button")}
          title={t("connect.cardTitle")}
          className="gap-1.5"
        >
          <QrCodeIcon className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">{t("connect.button")}</span>
        </Button>
      )}

      <ConnectDevicesDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
