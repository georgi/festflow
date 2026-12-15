import express from "express";
import type { OrderStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { asyncHandler, sendBadRequest, sendNotFound } from "../lib/http";
import { getNetworkInfo } from "../lib/network";
import type { RealtimeEvent } from "../realtime";
import { requireAuth, requireRole } from "../auth/middleware";
import type { AuthUser } from "../auth/middleware";
import { hashPin, verifyPin } from "../auth/pin";
import { clearSessionCookie, setSessionCookie } from "../auth/session";

const VALID_ORDER_STATUSES: ReadonlySet<string> = new Set(["OPEN", "DONE", "CANCELED"]);
const ROLE_ENUM = z.enum(["WAITER", "KITCHEN", "BAR", "CASHIER", "ADMIN"]);

function isOrderStatus(value: string): value is OrderStatus {
  return VALID_ORDER_STATUSES.has(value);
}

function canViewPrices(roles: AuthUser["roles"]): boolean {
  return roles.includes("CASHIER") || roles.includes("ADMIN");
}

function stripMenuItemPrice<T extends { priceCents?: number }>(item: T): Omit<T, "priceCents"> {
  const { priceCents: _priceCents, ...rest } = item;
  return rest;
}

function stripOrderPrices<
  T extends {
    lines: Array<{
      unitPriceCents?: number;
      menuItem: { priceCents?: number };
    }>;
  }
>(order: T) {
  return {
    ...order,
    lines: order.lines.map(({ unitPriceCents: _unitPriceCents, menuItem, ...line }) => ({
      ...line,
      menuItem: stripMenuItemPrice(menuItem)
    }))
  };
}

class LoginRateLimiter {
  private readonly attempts = new Map<string, number[]>();
  private lastCleanup = Date.now();

  constructor(
    private readonly maxFailedAttempts = 5,
    private readonly windowMs = 60_000
  ) {}

  private cleanupIfNeeded(now: number) {
    if (now - this.lastCleanup < this.windowMs && this.attempts.size < 1000) {
      return;
    }
    this.lastCleanup = now;
    const cutoff = now - this.windowMs;
    for (const [key, timestamps] of this.attempts.entries()) {
      const recent = timestamps.filter((t) => t > cutoff);
      if (recent.length === 0) {
        this.attempts.delete(key);
      } else {
        this.attempts.set(key, recent);
      }
    }
  }

  private getRecent(key: string, now: number): number[] {
    const existing = this.attempts.get(key);
    if (!existing) return [];
    const cutoff = now - this.windowMs;
    const recent = existing.filter((t) => t > cutoff);
    if (recent.length === 0) {
      this.attempts.delete(key);
    } else if (recent.length !== existing.length) {
      this.attempts.set(key, recent);
    }
    return recent;
  }

  isLimited(key: string, now = Date.now()): boolean {
    this.cleanupIfNeeded(now);
    return this.getRecent(key, now).length >= this.maxFailedAttempts;
  }

  recordFailure(key: string, now = Date.now()): void {
    this.cleanupIfNeeded(now);
    const recent = this.getRecent(key, now);
    recent.push(now);
    this.attempts.set(key, recent);
  }

  clear(key: string): void {
    this.attempts.delete(key);
  }
}

export type CreateApiRouterOptions = {
  broadcast: (event: RealtimeEvent) => void;
  getPort?: () => number | undefined;
};

export function createApiRouter(opts: CreateApiRouterOptions) {
  const router = express.Router();
  const loginRateLimiter = new LoginRateLimiter();

  router.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // Public endpoint: LAN network discovery for offline QR code onboarding
  router.get("/network-info", (req, res) => {
    const portFromOption = opts.getPort?.();
    const portFromSocket = req.socket?.localPort;
    const envPort = Number(process.env.PORT ?? "3000");
    const fallbackPort =
      Number.isInteger(envPort) && envPort > 0 && envPort <= 65535 ? envPort : 3000;

    const port =
      typeof portFromOption === "number" &&
      Number.isInteger(portFromOption) &&
      portFromOption > 0 &&
      portFromOption <= 65535
        ? portFromOption
        : typeof portFromSocket === "number" &&
            Number.isInteger(portFromSocket) &&
            portFromSocket > 0 &&
            portFromSocket <= 65535
          ? portFromSocket
          : fallbackPort;

    res.setHeader("Cache-Control", "no-store");
    res.json(getNetworkInfo(port));
  });

  router.get(
    "/auth/me",
    asyncHandler(async (req, res) => {
      const user = await requireAuth(req, res);
      if (!user) return;
      res.json({ user });
    })
  );

  // Public endpoint: list active users for login card selection (no PIN hash exposed)
  router.get(
    "/auth/users",
    asyncHandler(async (_req, res) => {
      const users = await prisma.user.findMany({
        where: { active: true },
        orderBy: { name: "asc" },
        select: { id: true, name: true, roles: { select: { role: true } } }
      });
      res.json(
        users.map((u) => ({
          id: u.id,
          name: u.name,
          roles: u.roles.map((r) => r.role)
        }))
      );
    })
  );

  router.post(
    "/auth/login",
    asyncHandler(async (req, res) => {
      // Accept either { userId, pin } or { name, pin }
      const bodyByUserId = z
        .object({
          userId: z.string().min(1),
          pin: z.string().min(3).max(12)
        })
        .safeParse(req.body);

      const bodyByName = z
        .object({
          name: z.string().min(1),
          pin: z.string().min(3).max(12)
        })
        .safeParse(req.body);

      if (!bodyByUserId.success && !bodyByName.success) {
        return sendBadRequest(res, "Invalid login payload");
      }

      const clientIp = req.ip || req.socket.remoteAddress || "unknown";
      const rateKey = bodyByUserId.success
        ? `${clientIp}:id:${bodyByUserId.data.userId}`
        : `${clientIp}:name:${bodyByName.data!.name.toLowerCase()}`;

      if (loginRateLimiter.isLimited(rateKey)) {
        res.status(429).json({ error: "Too many login attempts" });
        return;
      }

      let user;
      let pin: string;

      if (bodyByUserId.success) {
        // Login by userId
        user = await prisma.user.findUnique({
          where: { id: bodyByUserId.data.userId },
          include: { roles: true }
        });
        pin = bodyByUserId.data.pin;
      } else {
        // Fallback: login by name
        user = await prisma.user.findUnique({
          where: { name: bodyByName.data!.name },
          include: { roles: true }
        });
        pin = bodyByName.data!.pin;
      }

      if (!user || !user.active || !user.pinHash) {
        loginRateLimiter.recordFailure(rateKey);
        res.status(401).json({ error: "Invalid credentials" });
        return;
      }
      if (!(await verifyPin(pin, user.pinHash))) {
        loginRateLimiter.recordFailure(rateKey);
        res.status(401).json({ error: "Invalid credentials" });
        return;
      }

      loginRateLimiter.clear(rateKey);
      setSessionCookie(res, { id: user.id });
      res.json({
        user: {
          id: user.id,
          name: user.name,
          roles: user.roles.map((r) => r.role)
        }
      });
    })
  );

  router.post(
    "/auth/logout",
    asyncHandler(async (_req, res) => {
      clearSessionCookie(res);
      res.json({ ok: true });
    })
  );

  // Users (admin only)
  router.get(
    "/users",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      const users = await prisma.user.findMany({
        orderBy: { name: "asc" },
        include: { roles: true }
      });
      res.json(
        users.map((u) => ({
          id: u.id,
          name: u.name,
          active: u.active,
          roles: u.roles.map((r) => r.role),
          createdAt: u.createdAt,
          updatedAt: u.updatedAt
        }))
      );
    })
  );

  router.post(
    "/users",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      const body = z
        .object({
          name: z.string().min(1),
          roles: z.array(ROLE_ENUM).min(1),
          pin: z.string().min(3).max(12)
        })
        .safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid user payload");

      const uniqueRoles = [...new Set(body.data.roles)];
      const pinHash = await hashPin(body.data.pin);

      const created = await prisma.user.create({
        data: {
          name: body.data.name,
          pinHash,
          roles: {
            create: uniqueRoles.map((role) => ({ role }))
          }
        },
        include: { roles: true }
      });

      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "user", id: created.id });
      res.status(201).json({
        id: created.id,
        name: created.name,
        active: created.active,
        roles: created.roles.map((r) => r.role),
        createdAt: created.createdAt,
        updatedAt: created.updatedAt
      });
    })
  );

  router.patch(
    "/users/:id",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
      const body = z
        .object({
          active: z.boolean().optional(),
          roles: z.array(ROLE_ENUM).min(1).optional(),
          pin: z.string().min(3).max(12).optional()
        })
        .safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid user payload");

      const pinHash = body.data.pin !== undefined ? await hashPin(body.data.pin) : undefined;
      const uniqueRoles = body.data.roles !== undefined ? [...new Set(body.data.roles)] : undefined;

      const updated = await prisma.$transaction(async (tx) => {
        const updateData: Prisma.UserUpdateInput = {};
        if (body.data.active !== undefined) updateData.active = body.data.active;
        if (pinHash !== undefined) updateData.pinHash = pinHash;

        await tx.user.update({
          where: { id },
          data: updateData
        });

        if (uniqueRoles !== undefined) {
          await tx.userRole.deleteMany({ where: { userId: id } });
          await tx.userRole.createMany({
            data: uniqueRoles.map((role) => ({ userId: id, role }))
          });
        }

        return tx.user.findUniqueOrThrow({
          where: { id },
          include: { roles: true }
        });
      });

      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "user", id: updated.id });
      res.json({
        id: updated.id,
        name: updated.name,
        active: updated.active,
        roles: updated.roles.map((r) => r.role),
        createdAt: updated.createdAt,
        updatedAt: updated.updatedAt
      });
    })
  );

  router.get(
    "/bootstrap",
    asyncHandler(async (req, res) => {
      const user = await requireAuth(req, res);
      if (!user) return;
      const [tables, stations, categories, items] = await Promise.all([
        prisma.table.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
        prisma.station.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
        prisma.menuCategory.findMany({ where: { active: true }, orderBy: { sortOrder: "asc" } }),
        prisma.menuItem.findMany({
          where: { active: true },
          orderBy: { name: "asc" },
          include: { station: true, category: true }
        })
      ]);

      const sanitizedItems = canViewPrices(user.roles)
        ? items
        : items.map((item) => stripMenuItemPrice(item));

      res.json({ tables, stations, categories, items: sanitizedItems });
    })
  );

  // Tables
  router.get(
    "/tables",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      res.json(await prisma.table.findMany({ orderBy: { name: "asc" } }));
    })
  );

  router.post(
    "/tables",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      const body = z.object({ name: z.string().min(1) }).safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid table payload");
      const table = await prisma.table.create({ data: { name: body.data.name } });
      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "table", id: table.id });
      res.status(201).json(table);
    })
  );

  router.patch(
    "/tables/:id",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
      const body = z.object({ name: z.string().min(1).optional(), active: z.boolean().optional() }).safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid table payload");

      const data: Prisma.TableUpdateInput = {};
      if (body.data.name !== undefined) data.name = body.data.name;
      if (body.data.active !== undefined) data.active = body.data.active;

      const table = await prisma.table.update({ where: { id }, data });
      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "table", id: table.id });
      res.json(table);
    })
  );

  // Stations
  router.get(
    "/stations",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      res.json(await prisma.station.findMany({ orderBy: { name: "asc" } }));
    })
  );

  router.post(
    "/stations",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      const body = z
        .object({
          name: z.string().min(1),
          type: z.enum(["KITCHEN", "BAR", "OTHER"])
        })
        .safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid station payload");
      const station = await prisma.station.create({ data: body.data });
      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "station", id: station.id });
      res.status(201).json(station);
    })
  );

  router.patch(
    "/stations/:id",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
      const body = z
        .object({
          name: z.string().min(1).optional(),
          type: z.enum(["KITCHEN", "BAR", "OTHER"]).optional(),
          active: z.boolean().optional()
        })
        .safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid station payload");

      const data: Prisma.StationUpdateInput = {};
      if (body.data.name !== undefined) data.name = body.data.name;
      if (body.data.type !== undefined) data.type = body.data.type;
      if (body.data.active !== undefined) data.active = body.data.active;

      const station = await prisma.station.update({ where: { id }, data });
      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "station", id: station.id });
      res.json(station);
    })
  );

  // Menu categories
  router.get(
    "/menu/categories",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      res.json(await prisma.menuCategory.findMany({ orderBy: { sortOrder: "asc" } }));
    })
  );

  router.post(
    "/menu/categories",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      const body = z
        .object({ name: z.string().min(1), sortOrder: z.number().int().optional() })
        .safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid category payload");
      const category = await prisma.menuCategory.create({
        data: { name: body.data.name, sortOrder: body.data.sortOrder ?? 0 }
      });
      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "menuCategory", id: category.id });
      res.status(201).json(category);
    })
  );

  router.patch(
    "/menu/categories/:id",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
      const body = z
        .object({
          name: z.string().min(1).optional(),
          sortOrder: z.number().int().optional(),
          active: z.boolean().optional()
        })
        .safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid category payload");

      const data: Prisma.MenuCategoryUpdateInput = {};
      if (body.data.name !== undefined) data.name = body.data.name;
      if (body.data.sortOrder !== undefined) data.sortOrder = body.data.sortOrder;
      if (body.data.active !== undefined) data.active = body.data.active;

      const category = await prisma.menuCategory.update({ where: { id }, data });
      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "menuCategory", id: category.id });
      res.json(category);
    })
  );

  // Menu items
  router.get(
    "/menu/items",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      const includeSoldOut = req.query.includeSoldOut === "1";
      const includeInactive = req.query.includeInactive === "1";
      const items = await prisma.menuItem.findMany({
        where: {
          ...(includeInactive ? {} : { active: true }),
          ...(includeSoldOut ? {} : { soldOut: false })
        },
        orderBy: { name: "asc" },
        include: { station: true, category: true }
      });
      res.json(items);
    })
  );

  router.post(
    "/menu/items",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      const body = z
        .object({
          name: z.string().min(1),
          priceCents: z.number().int().min(0),
          categoryId: z.string().min(1),
          stationId: z.string().min(1)
        })
        .safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid menu item payload");

      const [category, station] = await Promise.all([
        prisma.menuCategory.findUnique({ where: { id: body.data.categoryId } }),
        prisma.station.findUnique({ where: { id: body.data.stationId } })
      ]);
      if (!category) return sendBadRequest(res, "Unknown categoryId");
      if (!station) return sendBadRequest(res, "Unknown stationId");

      const item = await prisma.menuItem.create({
        data: {
          name: body.data.name,
          priceCents: body.data.priceCents,
          categoryId: category.id,
          stationId: station.id
        },
        include: { station: true, category: true }
      });
      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "menuItem", id: item.id });
      res.status(201).json(item);
    })
  );

  router.patch(
    "/menu/items/:id",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["ADMIN"]);
      if (!user) return;
      const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
      const body = z
        .object({
          name: z.string().min(1).optional(),
          priceCents: z.number().int().min(0).optional(),
          soldOut: z.boolean().optional(),
          active: z.boolean().optional(),
          categoryId: z.string().min(1).optional(),
          stationId: z.string().min(1).optional()
        })
        .safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid menu item payload");

      const data: Prisma.MenuItemUncheckedUpdateInput = {};
      if (body.data.name !== undefined) data.name = body.data.name;
      if (body.data.priceCents !== undefined) data.priceCents = body.data.priceCents;
      if (body.data.soldOut !== undefined) data.soldOut = body.data.soldOut;
      if (body.data.active !== undefined) data.active = body.data.active;
      if (body.data.categoryId !== undefined) data.categoryId = body.data.categoryId;
      if (body.data.stationId !== undefined) data.stationId = body.data.stationId;

      const item = await prisma.menuItem.update({
        where: { id },
        data,
        include: { station: true, category: true }
      });
      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "menuItem", id: item.id });
      res.json(item);
    })
  );

  // Orders
  router.get(
    "/orders",
    asyncHandler(async (req, res) => {
      const user = await requireAuth(req, res);
      if (!user) return;

      const canViewAllOrders = user.roles.includes("CASHIER") || user.roles.includes("ADMIN");
      const canViewOwnOrders = user.roles.includes("WAITER");
      if (!canViewAllOrders && !canViewOwnOrders) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }

      // Support single status or comma-separated list of statuses
      const statusParam = req.query.status;
      let statusWhere: Prisma.OrderWhereInput = {};
      if (typeof statusParam === "string" && statusParam.length > 0) {
        const validStatuses = statusParam
          .split(",")
          .map((s) => s.trim())
          .filter(isOrderStatus);
        if (validStatuses.length === 1 && validStatuses[0]) {
          statusWhere = { status: validStatuses[0] };
        } else if (validStatuses.length > 1) {
          statusWhere = { status: { in: validStatuses } };
        }
      }

      const mine = req.query.mine === "1";
      const mineWhere: Prisma.OrderWhereInput = !canViewAllOrders || mine ? { createdById: user.id } : {};

      const orders = await prisma.order.findMany({
        where: { ...statusWhere, ...mineWhere },
        orderBy: { createdAt: "desc" },
        include: {
          table: true,
          lines: {
            orderBy: { createdAt: "asc" },
            include: { menuItem: true, station: true }
          }
        }
      });

      const showPrices = canViewPrices(user.roles);
      res.json(showPrices ? orders : orders.map((order) => stripOrderPrices(order)));
    })
  );

  router.post(
    "/orders",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["WAITER"]);
      if (!user) return;
      const body = z
        .object({
          tableId: z.string().min(1),
          lines: z
            .array(
              z.object({
                menuItemId: z.string().min(1),
                qty: z.number().int().min(1),
                note: z.string().max(200).optional()
              })
            )
            .min(1)
        })
        .safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid order payload");

      const table = await prisma.table.findUnique({ where: { id: body.data.tableId } });
      if (!table || !table.active) return sendBadRequest(res, "Unknown or inactive tableId");

      const menuItemIds = [...new Set(body.data.lines.map((l) => l.menuItemId))];
      const menuItems = await prisma.menuItem.findMany({
        where: { id: { in: menuItemIds }, active: true },
        include: { station: true }
      });
      const menuItemsById = new Map(menuItems.map((m) => [m.id, m]));

      for (const line of body.data.lines) {
        const item = menuItemsById.get(line.menuItemId);
        if (!item) return sendBadRequest(res, `Unknown menuItemId: ${line.menuItemId}`);
        if (item.soldOut) return sendBadRequest(res, `Sold out: ${item.name}`);
      }

      const order = await prisma.order.create({
        data: {
          tableId: table.id,
          createdByName: user.name,
          createdById: user.id,
          lines: {
            create: body.data.lines.map((l) => {
              const item = menuItemsById.get(l.menuItemId)!;
              return {
                menuItemId: item.id,
                qty: l.qty,
                unitPriceCents: item.priceCents,
                ...(l.note !== undefined ? { note: l.note } : {}),
                stationId: item.stationId
              };
            })
          }
        },
        include: {
          table: true,
          lines: { include: { menuItem: true, station: true }, orderBy: { createdAt: "asc" } }
        }
      });

      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "order", id: order.id });
      res.status(201).json(canViewPrices(user.roles) ? order : stripOrderPrices(order));
    })
  );

  router.patch(
    "/orders/:id/cancel",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["WAITER", "ADMIN"]);
      if (!user) return;
      const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
      const body = z.object({ reason: z.string().max(200).optional() }).safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid cancel payload");

      const existing = await prisma.order.findUnique({ where: { id } });
      if (!existing) return sendNotFound(res, "Order not found");

      if (!user.roles.includes("ADMIN") && existing.createdById !== user.id) {
        res.status(403).json({ error: "Forbidden" });
        return;
      }

      if (existing.status === "CANCELED") {
        return sendBadRequest(res, "Order is already canceled");
      }
      if (existing.status === "DONE") {
        return sendBadRequest(res, "Cannot cancel a completed order");
      }
      if (existing.paymentStatus === "PAID") {
        return sendBadRequest(res, "Cannot cancel a paid order");
      }

      const order = await prisma.$transaction(async (tx) => {
        const updated = await tx.order.update({
          where: { id },
          data: { status: "CANCELED", canceledReason: body.data.reason ?? "canceled" }
        });
        await tx.orderLine.updateMany({ where: { orderId: id }, data: { status: "CANCELED" } });
        return updated;
      });

      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "order", id: order.id });
      res.json(order);
    })
  );

  // Mark order as paid (Cashier)
  router.patch(
    "/orders/:id/pay",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["CASHIER", "ADMIN"]);
      if (!user) return;
      const { id } = z.object({ id: z.string().min(1) }).parse(req.params);

      const existing = await prisma.order.findUnique({ where: { id } });
      if (!existing) return sendNotFound(res, "Order not found");
      if (existing.status === "CANCELED") {
        return sendBadRequest(res, "Cannot pay for a canceled order");
      }

      const order = await prisma.order.update({
        where: { id },
        data: {
          paymentStatus: "PAID",
          paidAt: new Date(),
          paidById: user.id
        },
        include: {
          table: true,
          lines: {
            include: { menuItem: true, station: true },
            orderBy: { createdAt: "asc" }
          }
        }
      });

      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "order", id: order.id });
      res.json(order);
    })
  );

  router.patch(
    "/order-lines/:id/status",
    asyncHandler(async (req, res) => {
      const user = await requireRole(req, res, ["KITCHEN", "BAR", "ADMIN"]);
      if (!user) return;
      const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
      const body = z
        .object({
          status: z.enum(["OPEN", "IN_PROGRESS", "DONE", "CANCELED"])
        })
        .safeParse(req.body);
      if (!body.success) return sendBadRequest(res, "Invalid status payload");

      const lineWithStation = await prisma.orderLine.findUnique({
        where: { id },
        include: { station: true, order: true }
      });
      if (!lineWithStation) return sendNotFound(res, "Order line not found");

      // Check station access based on user roles (OTHER requires ADMIN)
      const hasKitchenRole = user.roles.includes("KITCHEN");
      const hasBarRole = user.roles.includes("BAR");
      const hasAdminRole = user.roles.includes("ADMIN");

      if (!hasAdminRole) {
        const allowed =
          (lineWithStation.station.type === "KITCHEN" && hasKitchenRole) ||
          (lineWithStation.station.type === "BAR" && hasBarRole);
        if (!allowed) {
          res.status(403).json({ error: "Forbidden" });
          return;
        }
      }

      if (lineWithStation.order.status === "CANCELED") {
        return sendBadRequest(res, "Cannot update lines of a canceled order");
      }

      const line = await prisma.$transaction(async (tx) => {
        const updatedLine = await tx.orderLine.update({
          where: { id },
          data: { status: body.data.status },
          include: { order: { include: { lines: true } } }
        });

        const allLines = updatedLine.order.lines;
        const allCanceled = allLines.length > 0 && allLines.every((l) => l.status === "CANCELED");
        const allNonCanceledDone =
          allLines.length > 0 &&
          allLines.some((l) => l.status !== "CANCELED") &&
          allLines.every((l) => l.status === "DONE" || l.status === "CANCELED");

        let nextOrderStatus: OrderStatus = updatedLine.order.status;
        if (allCanceled) {
          nextOrderStatus = "CANCELED";
        } else if (allNonCanceledDone) {
          nextOrderStatus = "DONE";
        } else if (
          updatedLine.order.status === "DONE" &&
          (body.data.status === "OPEN" || body.data.status === "IN_PROGRESS")
        ) {
          nextOrderStatus = "OPEN";
        }

        if (nextOrderStatus !== updatedLine.order.status) {
          const updatedOrder = await tx.order.update({
            where: { id: updatedLine.orderId },
            data: { status: nextOrderStatus }
          });
          updatedLine.order.status = updatedOrder.status;
        }

        return updatedLine;
      });

      opts.broadcast({ type: "db.change", ts: Date.now(), entity: "orderLine", id: line.id });

      if (canViewPrices(user.roles)) {
        res.json(line);
        return;
      }

      const { unitPriceCents: _unitPriceCents, order, ...restLine } = line;
      res.json({
        ...restLine,
        order: {
          ...order,
          lines: order.lines.map(({ unitPriceCents: _linePrice, ...l }) => l)
        }
      });
    })
  );

  // Station boards (kitchen/bar)
  router.get(
    "/board",
    asyncHandler(async (req, res) => {
      const parsed = z.object({ stationType: z.enum(["KITCHEN", "BAR"]) }).safeParse(req.query);
      if (!parsed.success) return sendBadRequest(res, "Missing stationType");

      const stationType = parsed.data.stationType;
      const user = await requireRole(req, res, stationType === "KITCHEN" ? ["KITCHEN", "ADMIN"] : ["BAR", "ADMIN"]);
      if (!user) return;

      const isAdmin = user.roles.includes("ADMIN");

      const orders = await prisma.order.findMany({
        where: { status: "OPEN" },
        orderBy: { createdAt: "asc" },
        include: {
          table: isAdmin,
          lines: {
            where: {
              station: { type: stationType },
              status: { in: ["OPEN", "IN_PROGRESS"] }
            },
            orderBy: { createdAt: "asc" },
            include: { menuItem: true, station: true }
          }
        }
      });

      const nonEmpty = orders.filter((o) => o.lines.length > 0);
      if (isAdmin) {
        res.json(nonEmpty);
        return;
      }

      res.json(
        nonEmpty.map(({ table: _table, ...order }) => stripOrderPrices(order))
      );
    })
  );

  router.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  return router;
}
