import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  redirect,
  Outlet
} from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ChefHat, CreditCard, ShieldCheck, UtensilsCrossed, Wine } from "lucide-react";
import { RoleBadgeHeader } from "./ui/RoleBadgeHeader";
import { AdminPage } from "./views/AdminPage";
import { BarPage } from "./views/BarPage";
import { CashierPage } from "./views/CashierPage";
import { KitchenPage } from "./views/KitchenPage";
import { LoginPage } from "./views/LoginPage";
import { WaiterPage } from "./views/WaiterPage";
import { LanguageSwitcher } from "./components/LanguageSwitcher";
import { ConnectDevicesCard } from "./components/ConnectDevices";
import type { Role } from "./api/types";

// Check if user's roles intersect with allowed roles
function canRolesAccessRoute(userRoles: Role[], allowedRoles: Role[]): boolean {
  return userRoles.some((role) => allowedRoles.includes(role));
}

async function requireRole(allowedRoles: Role[], nextPath: string) {
  const res = await fetch("/api/auth/me", { headers: { Accept: "application/json" } });
  if (!res.ok) {
    // Not authenticated - redirect to login with next path (no role param)
    throw redirect({ to: "/login", search: { next: nextPath } });
  }
  const data = (await res.json()) as { user: { roles: Role[] } };
  
  // Check if user's roles allow access to this route
  if (!canRolesAccessRoute(data.user.roles, allowedRoles)) {
    throw redirect({ to: "/login", search: { next: nextPath } });
  }
  
  return data.user;
}

const rootRoute = createRootRoute({
  component: () => (
    <div className="min-h-dvh">
      <Outlet />
    </div>
  )
});

const waiterRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/waiter",
  beforeLoad: async ({ location }) => {
    await requireRole(["WAITER"], location.pathname);
  },
  component: () => (
    <>
      <RoleBadgeHeader role="Waiter" />
      <WaiterPage />
    </>
  )
});

const kitchenRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/kitchen",
  beforeLoad: async ({ location }) => {
    await requireRole(["KITCHEN", "ADMIN"], location.pathname);
  },
  component: () => (
    <>
      <RoleBadgeHeader role="Kitchen" />
      <KitchenPage />
    </>
  )
});

const barRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bar",
  beforeLoad: async ({ location }) => {
    await requireRole(["BAR", "ADMIN"], location.pathname);
  },
  component: () => (
    <>
      <RoleBadgeHeader role="Bar" />
      <BarPage />
    </>
  )
});

const cashierRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/cashier",
  beforeLoad: async ({ location }) => {
    await requireRole(["CASHIER", "ADMIN"], location.pathname);
  },
  component: () => (
    <>
      <RoleBadgeHeader role="Cashier" />
      <CashierPage />
    </>
  )
});

const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin",
  beforeLoad: async ({ location }) => {
    await requireRole(["ADMIN"], location.pathname);
  },
  component: () => (
    <>
      <RoleBadgeHeader role="Admin" />
      <AdminPage />
    </>
  )
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: () => <LoginPage />
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => {
    const { t } = useTranslation();
    const roleCardClass =
      "group flex items-center gap-3.5 rounded-xl border border-border bg-card p-4 text-base font-medium text-card-foreground shadow-sm transition-colors hover:border-primary/40 hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";
    const iconWellClass =
      "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary transition-colors group-hover:bg-primary/15";

    return (
      <div className="min-h-dvh bg-muted/30">
        <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-12">
          <header className="flex items-start justify-between gap-4 border-b border-border/80 pb-6">
            <div>
              <h1 className="text-3xl font-semibold tracking-tight text-foreground">
                {t("app.title")}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">
                {t("app.tagline")}
              </p>
            </div>
            <LanguageSwitcher />
          </header>

          <main className="mt-8 grid gap-8 lg:grid-cols-[1.1fr_0.9fr] lg:items-start">
            <section aria-labelledby="roles-heading" className="space-y-4">
              <div>
                <h2
                  id="roles-heading"
                  className="text-base font-semibold tracking-tight text-foreground"
                >
                  {t("app.chooseRole")}
                </h2>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  {t("app.chooseRoleHint")}
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Link className={roleCardClass} to="/waiter">
                  <span className={iconWellClass}>
                    <UtensilsCrossed className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span>{t("roles.waiter")}</span>
                </Link>
                <Link className={roleCardClass} to="/kitchen">
                  <span className={iconWellClass}>
                    <ChefHat className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span>{t("roles.kitchen")}</span>
                </Link>
                <Link className={roleCardClass} to="/bar">
                  <span className={iconWellClass}>
                    <Wine className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span>{t("roles.bar")}</span>
                </Link>
                <Link className={roleCardClass} to="/cashier">
                  <span className={iconWellClass}>
                    <CreditCard className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span>{t("roles.cashier")}</span>
                </Link>
                <Link className={`${roleCardClass} sm:col-span-2`} to="/admin">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-secondary-foreground transition-colors group-hover:bg-primary/10 group-hover:text-primary">
                    <ShieldCheck className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span>{t("roles.admin")}</span>
                </Link>
              </div>
            </section>

            <ConnectDevicesCard />
          </main>
        </div>
      </div>
    );
  }
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  loginRoute,
  waiterRoute,
  kitchenRoute,
  barRoute,
  cashierRoute,
  adminRoute
]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
