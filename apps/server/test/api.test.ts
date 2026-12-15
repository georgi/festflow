import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

type SqliteDatabase = {
  exec(sql: string): void;
  prepare(sql: string): { get(...params: unknown[]): unknown };
  close(): void;
};
type SqliteDatabaseCtor = new (filename: string) => SqliteDatabase;
const require = createRequire(import.meta.url);
const Database = require("better-sqlite3") as SqliteDatabaseCtor;

const testDir = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(testDir, "../prisma/migrations");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "festflow-server-test-"));
const dbPath = path.join(tmpDir, "test.db");
const normalizedDbPath =
  process.platform === "win32" && !dbPath.startsWith("\\\\")
    ? dbPath.replace(/\\/g, "/")
    : dbPath;
process.env.DATABASE_URL = `file:${normalizedDbPath}`;
process.env.SESSION_SECRET = "test-session-secret-0123456789abcdef";
process.env.COOKIE_SECURE = "false";

function applyMigrations(targetDbPath: string, upToCount?: number) {
  const db = new Database(targetDbPath);
  try {
    const folders = fs
      .readdirSync(migrationsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    const selected = upToCount !== undefined ? folders.slice(0, upToCount) : folders;
    for (const folder of selected) {
      const sql = fs.readFileSync(path.join(migrationsDir, folder, "migration.sql"), "utf8");
      db.exec(sql);
    }
  } finally {
    db.close();
  }
}

applyMigrations(dbPath);

// Dynamic imports after DATABASE_URL is configured
const { prisma } = await import("../src/db");
const { hashPin, verifyPin } = await import("../src/auth/pin");
const { createServer } = await import("../src/index");

type TestServer = Awaited<ReturnType<typeof createServer>>;

let testServer: TestServer;
let baseUrl: string;
let wsBaseUrl: string;

// Seeded fixture IDs
let kitchenStationId: string;
let barStationId: string;
let otherStationId: string;
let foodCategoryId: string;
let burgerItemId: string;
let beerItemId: string;
let specialItemId: string;
let inactiveItemId: string;
let soldOutItemId: string;
let table1Id: string;
let disabledTableId: string;
let waiter1Id: string;
let waiter2Id: string;
let cashierId: string;
let kitchenUserId: string;
let barUserId: string;
let adminUserId: string;
let inactiveUserId: string;

function extractCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie");
  assert.ok(setCookie, "Expected Set-Cookie header");
  const firstPart = setCookie.split(";")[0];
  assert.ok(firstPart, "Expected cookie key=value");
  return firstPart;
}

async function apiRequest(
  pathname: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
  } = {}
) {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (options.body !== undefined) headers["content-type"] = "application/json";

  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
  });

  const text = await res.text();
  let json: unknown = null;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
  }
  return { res, status: res.status, json, text };
}

async function loginAs(name: string, pin: string): Promise<{ cookie: string; setCookieHeader: string; res: Response }> {
  const { res, status } = await apiRequest("/api/auth/login", {
    method: "POST",
    body: { name, pin }
  });
  assert.equal(status, 200, `Login failed for ${name}`);
  const setCookieHeader = res.headers.get("set-cookie") ?? "";
  return { cookie: extractCookie(res), setCookieHeader, res };
}

before(async () => {
  const kitchen = await prisma.station.create({ data: { name: "Kitchen", type: "KITCHEN" } });
  const bar = await prisma.station.create({ data: { name: "Bar", type: "BAR" } });
  const other = await prisma.station.create({ data: { name: "Dessert", type: "OTHER" } });
  kitchenStationId = kitchen.id;
  barStationId = bar.id;
  otherStationId = other.id;

  const food = await prisma.menuCategory.create({ data: { name: "Food", sortOrder: 1 } });
  foodCategoryId = food.id;

  const burger = await prisma.menuItem.create({
    data: { name: "Burger", priceCents: 950, categoryId: food.id, stationId: kitchen.id }
  });
  const beer = await prisma.menuItem.create({
    data: { name: "Beer", priceCents: 450, categoryId: food.id, stationId: bar.id }
  });
  const special = await prisma.menuItem.create({
    data: { name: "Cake", priceCents: 550, categoryId: food.id, stationId: other.id }
  });
  const inactiveItem = await prisma.menuItem.create({
    data: { name: "Old Item", priceCents: 300, active: false, categoryId: food.id, stationId: kitchen.id }
  });
  const soldOutItem = await prisma.menuItem.create({
    data: { name: "Salad", priceCents: 600, soldOut: true, categoryId: food.id, stationId: kitchen.id }
  });
  burgerItemId = burger.id;
  beerItemId = beer.id;
  specialItemId = special.id;
  inactiveItemId = inactiveItem.id;
  soldOutItemId = soldOutItem.id;

  const table1 = await prisma.table.create({ data: { name: "Table 1", active: true } });
  const disabledTable = await prisma.table.create({ data: { name: "Table 99", active: false } });
  table1Id = table1.id;
  disabledTableId = disabledTable.id;

  const createUser = async (
    name: string,
    roles: ("WAITER" | "KITCHEN" | "BAR" | "CASHIER" | "ADMIN")[],
    pin: string,
    active = true
  ) => {
    const pinHash = await hashPin(pin);
    return prisma.user.create({
      data: {
        name,
        pinHash,
        active,
        roles: { create: roles.map((role) => ({ role })) }
      }
    });
  };

  waiter1Id = (await createUser("WaiterOne", ["WAITER"], "1111")).id;
  waiter2Id = (await createUser("WaiterTwo", ["WAITER"], "2222")).id;
  cashierId = (await createUser("CashierOne", ["CASHIER"], "3333")).id;
  kitchenUserId = (await createUser("KitchenOne", ["KITCHEN"], "4444")).id;
  barUserId = (await createUser("BarOne", ["BAR"], "5555")).id;
  adminUserId = (await createUser("AdminOne", ["ADMIN"], "0000")).id;
  inactiveUserId = (await createUser("DisabledUser", ["WAITER"], "9999", false)).id;

  testServer = await createServer({ mode: "api", heartbeatIntervalMs: 60_000 });
  await new Promise<void>((resolve) => {
    testServer.server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = testServer.server.address();
  assert.ok(addr && typeof addr === "object");
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
});

async function removeDirWithRetry(dirPath: string, retries = 10, delayMs = 100) {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (attempt < retries && (code === "EBUSY" || code === "EPERM" || code === "ENOTEMPTY")) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      if (process.platform === "win32" && (code === "EBUSY" || code === "EPERM")) {
        return;
      }
      throw err;
    }
  }
}

after(async () => {
  await testServer?.close();
  await prisma.$disconnect();
  await removeDirWithRetry(tmpDir);
});

describe("Auth, PIN hashing, cookie security & rate limiting", () => {
  it("hashes and verifies PINs asynchronously with scrypt", async () => {
    const hash = await hashPin("4321");
    assert.ok(hash.startsWith("scrypt$16384$8$1$"));
    assert.equal(await verifyPin("4321", hash), true);
    assert.equal(await verifyPin("0000", hash), false);
    assert.equal(await verifyPin("4321", "invalid-format"), false);
  });

  it("respects COOKIE_SECURE flag on login cookie even when NODE_ENV=production", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevCookieSecure = process.env.COOKIE_SECURE;

    try {
      process.env.NODE_ENV = "production";
      process.env.COOKIE_SECURE = "false";
      const lanLogin = await loginAs("AdminOne", "0000");
      assert.equal(lanLogin.setCookieHeader.includes("Secure"), false);

      process.env.COOKIE_SECURE = "true";
      const httpsLogin = await loginAs("AdminOne", "0000");
      assert.equal(httpsLogin.setCookieHeader.includes("Secure"), true);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevCookieSecure === undefined) delete process.env.COOKIE_SECURE;
      else process.env.COOKIE_SECURE = prevCookieSecure;
    }
  });

  it("rejects tampered session cookies and uses non-hardcoded secret in production when SESSION_SECRET is unset", async () => {
    const { cookie } = await loginAs("AdminOne", "0000");
    const tampered = `${cookie.slice(0, -2)}AA`;
    const tamperedRes = await apiRequest("/api/auth/me", { cookie: tampered });
    assert.equal(tamperedRes.status, 401);

    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.SESSION_SECRET;
    try {
      process.env.NODE_ENV = "production";
      delete process.env.SESSION_SECRET;

      // Login generates a token signed with the generated production secret (not "dev-only-change-me")
      const prodLogin = await loginAs("AdminOne", "0000");
      const okMe = await apiRequest("/api/auth/me", { cookie: prodLogin.cookie });
      assert.equal(okMe.status, 200);

      // Switching to non-production uses "dev-only-change-me", so the prod cookie must NOT verify
      process.env.NODE_ENV = "development";
      const devCheck = await apiRequest("/api/auth/me", { cookie: prodLogin.cookie });
      assert.equal(devCheck.status, 401);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete process.env.SESSION_SECRET;
      else process.env.SESSION_SECRET = prevSecret;
    }
  });

  it("rate limits after 5 failed login attempts and clears count on success", async () => {
    // 3 failures followed by success resets the counter
    for (let i = 0; i < 3; i++) {
      const fail = await apiRequest("/api/auth/login", {
        method: "POST",
        body: { name: "WaiterOne", pin: "9999" }
      });
      assert.equal(fail.status, 401);
    }
    const ok = await apiRequest("/api/auth/login", {
      method: "POST",
      body: { name: "WaiterOne", pin: "1111" }
    });
    assert.equal(ok.status, 200);

    // Now 5 failures trigger 429 on the 6th attempt
    for (let i = 0; i < 5; i++) {
      const fail = await apiRequest("/api/auth/login", {
        method: "POST",
        body: { name: "WaiterTwo", pin: "9999" }
      });
      assert.equal(fail.status, 401);
    }
    const blocked = await apiRequest("/api/auth/login", {
      method: "POST",
      body: { name: "WaiterTwo", pin: "2222" }
    });
    assert.equal(blocked.status, 429);
    assert.deepEqual(blocked.json, { error: "Too many login attempts" });

    // Inactive user login fails with 401
    const inactiveFail = await apiRequest("/api/auth/login", {
      method: "POST",
      body: { userId: inactiveUserId, pin: "9999" }
    });
    assert.equal(inactiveFail.status, 401);
  });
});

describe("WebSocket authentication & realtime broadcasts", () => {
  it("rejects unauthenticated and inactive-user WebSocket connections", async () => {
    const connectExpectStatus = (cookie?: string) =>
      new Promise<number>((resolve, reject) => {
        const ws = new WebSocket(`${wsBaseUrl}/ws`, cookie ? { headers: { cookie } } : undefined);
        ws.on("unexpected-response", (_req, res) => {
          resolve(res.statusCode ?? 0);
        });
        ws.on("open", () => {
          ws.close();
          reject(new Error("Unauthorized WS should not open"));
        });
        ws.on("error", () => {
          // expected after unexpected-response
        });
      });

    assert.equal(await connectExpectStatus(), 401);

    // Create a user, log in to obtain a valid signed session cookie, then deactivate the user
    const admin = await loginAs("AdminOne", "0000");
    const created = await apiRequest("/api/users", {
      method: "POST",
      cookie: admin.cookie,
      body: { name: "WsTempUser", roles: ["WAITER"], pin: "4567" }
    });
    assert.equal(created.status, 201);
    const tempId = (created.json as { id: string }).id;
    const tempLogin = await loginAs("WsTempUser", "4567");

    const deactivate = await apiRequest(`/api/users/${tempId}`, {
      method: "PATCH",
      cookie: admin.cookie,
      body: { active: false }
    });
    assert.equal(deactivate.status, 200);

    // Previously valid session cookie must now be rejected on /ws upgrade
    assert.equal(await connectExpectStatus(tempLogin.cookie), 401);
  });

  it("allows authenticated active users and delivers hello + db.change events", async () => {
    const { cookie } = await loginAs("AdminOne", "0000");

    const received: Array<{ type: string; entity?: string }> = [];
    const ws = new WebSocket(`${wsBaseUrl}/ws`, {
      headers: { cookie }
    });

    await new Promise<void>((resolve, reject) => {
      ws.once("message", (data) => {
        received.push(JSON.parse(String(data)));
        resolve();
      });
      ws.once("error", reject);
    });

    assert.equal(received[0]?.type, "hello");

    const changePromise = new Promise<{ type: string; entity?: string }>((resolve, reject) => {
      ws.once("message", (data) => resolve(JSON.parse(String(data))));
      ws.once("error", reject);
    });

    const tableRes = await apiRequest("/api/tables", {
      method: "POST",
      cookie,
      body: { name: "Table WS" }
    });
    assert.equal(tableRes.status, 201);

    const changeEvent = await changePromise;
    assert.equal(changeEvent.type, "db.change");
    assert.equal(changeEvent.entity, "table");

    ws.close();
  });
});

describe("Orders, unitPriceCents snapshot, cancel rules & line state transitions", () => {
  it("rejects orders on disabled tables and snapshots unitPriceCents on creation", async () => {
    const waiter = await loginAs("WaiterOne", "1111");
    const admin = await loginAs("AdminOne", "0000");
    const cashier = await loginAs("CashierOne", "3333");

    const disabledRes = await apiRequest("/api/orders", {
      method: "POST",
      cookie: waiter.cookie,
      body: { tableId: disabledTableId, lines: [{ menuItemId: burgerItemId, qty: 1 }] }
    });
    assert.equal(disabledRes.status, 400);

    const createRes = await apiRequest("/api/orders", {
      method: "POST",
      cookie: waiter.cookie,
      body: {
        tableId: table1Id,
        lines: [
          { menuItemId: burgerItemId, qty: 2, note: "no onions" },
          { menuItemId: beerItemId, qty: 1 }
        ]
      }
    });
    assert.equal(createRes.status, 201);
    const createdOrder = createRes.json as {
      id: string;
      lines: Array<{ id: string; unitPriceCents?: number; menuItem: { priceCents?: number } }>;
    };
    // Waiter-only response should not leak prices
    assert.equal(createdOrder.lines[0]?.unitPriceCents, undefined);
    assert.equal(createdOrder.lines[0]?.menuItem.priceCents, undefined);

    // Update menu item price after order creation
    const patchItem = await apiRequest(`/api/menu/items/${burgerItemId}`, {
      method: "PATCH",
      cookie: admin.cookie,
      body: { priceCents: 1200 }
    });
    assert.equal(patchItem.status, 200);

    // Cashier sees snapshotted unitPriceCents (950), even though menuItem.priceCents is now 1200
    const cashierOrders = await apiRequest("/api/orders?status=OPEN", { cookie: cashier.cookie });
    assert.equal(cashierOrders.status, 200);
    const orders = cashierOrders.json as Array<{
      id: string;
      lines: Array<{ menuItemId: string; unitPriceCents: number; menuItem: { priceCents: number } }>;
    }>;
    const found = orders.find((o) => o.id === createdOrder.id);
    assert.ok(found);
    const burgerLine = found.lines.find((l) => l.menuItemId === burgerItemId);
    assert.equal(burgerLine?.unitPriceCents, 950);
    assert.equal(burgerLine?.menuItem.priceCents, 1200);
  });

  it("enforces cancel ownership and blocks canceling DONE, CANCELED, or PAID orders", async () => {
    const waiter1 = await loginAs("WaiterOne", "1111");
    const admin = await loginAs("AdminOne", "0000");
    const cashier = await loginAs("CashierOne", "3333");
    const kitchen = await loginAs("KitchenOne", "4444");

    // Create a fresh waiter user (since WaiterTwo was rate-limited in earlier test)
    const createWaiter3 = await apiRequest("/api/users", {
      method: "POST",
      cookie: admin.cookie,
      body: { name: "WaiterThree", roles: ["WAITER", "WAITER"], pin: "6666" }
    });
    assert.equal(createWaiter3.status, 201);
    assert.deepEqual((createWaiter3.json as { roles: string[] }).roles, ["WAITER"]);
    const waiter3 = await loginAs("WaiterThree", "6666");

    // WaiterOne creates an order
    const order1Res = await apiRequest("/api/orders", {
      method: "POST",
      cookie: waiter1.cookie,
      body: { tableId: table1Id, lines: [{ menuItemId: burgerItemId, qty: 1 }] }
    });
    assert.equal(order1Res.status, 201);
    const order1 = order1Res.json as { id: string; lines: Array<{ id: string }> };

    // WaiterThree cannot cancel WaiterOne's order (403)
    const forbiddenCancel = await apiRequest(`/api/orders/${order1.id}/cancel`, {
      method: "PATCH",
      cookie: waiter3.cookie,
      body: { reason: "not mine" }
    });
    assert.equal(forbiddenCancel.status, 403);

    // WaiterOne can cancel their own OPEN order
    const okCancel = await apiRequest(`/api/orders/${order1.id}/cancel`, {
      method: "PATCH",
      cookie: waiter1.cookie,
      body: { reason: "customer changed mind" }
    });
    assert.equal(okCancel.status, 200);

    // Cannot cancel already CANCELED order (400)
    const doubleCancel = await apiRequest(`/api/orders/${order1.id}/cancel`, {
      method: "PATCH",
      cookie: admin.cookie,
      body: {}
    });
    assert.equal(doubleCancel.status, 400);

    // Cannot update line status of a CANCELED order (400)
    const canceledLineUpdate = await apiRequest(`/api/order-lines/${order1.lines[0]!.id}/status`, {
      method: "PATCH",
      cookie: kitchen.cookie,
      body: { status: "IN_PROGRESS" }
    });
    assert.equal(canceledLineUpdate.status, 400);

    // Cannot cancel a PAID order (400)
    const paidOrderRes = await apiRequest("/api/orders", {
      method: "POST",
      cookie: waiter1.cookie,
      body: { tableId: table1Id, lines: [{ menuItemId: burgerItemId, qty: 1 }] }
    });
    const paidOrder = paidOrderRes.json as { id: string };
    const payRes = await apiRequest(`/api/orders/${paidOrder.id}/pay`, {
      method: "PATCH",
      cookie: cashier.cookie
    });
    assert.equal(payRes.status, 200);

    const cancelPaid = await apiRequest(`/api/orders/${paidOrder.id}/cancel`, {
      method: "PATCH",
      cookie: admin.cookie,
      body: {}
    });
    assert.equal(cancelPaid.status, 400);

    // Cannot cancel a DONE order (400)
    const doneOrderRes = await apiRequest("/api/orders", {
      method: "POST",
      cookie: waiter1.cookie,
      body: { tableId: table1Id, lines: [{ menuItemId: burgerItemId, qty: 1 }] }
    });
    const doneOrder = doneOrderRes.json as { id: string; lines: Array<{ id: string }> };
    const markDone = await apiRequest(`/api/order-lines/${doneOrder.lines[0]!.id}/status`, {
      method: "PATCH",
      cookie: kitchen.cookie,
      body: { status: "DONE" }
    });
    assert.equal(markDone.status, 200);
    assert.equal((markDone.json as { order: { status: string } }).order.status, "DONE");

    const cancelDone = await apiRequest(`/api/orders/${doneOrder.id}/cancel`, {
      method: "PATCH",
      cookie: waiter1.cookie,
      body: {}
    });
    assert.equal(cancelDone.status, 400);
  });

  it("handles line status transitions, undo reopening, all-canceled order status, and OTHER station auth", async () => {
    const waiter1 = await loginAs("WaiterOne", "1111");
    const kitchen = await loginAs("KitchenOne", "4444");
    const bar = await loginAs("BarOne", "5555");
    const admin = await loginAs("AdminOne", "0000");

    // Order with KITCHEN + OTHER station lines
    const orderRes = await apiRequest("/api/orders", {
      method: "POST",
      cookie: waiter1.cookie,
      body: {
        tableId: table1Id,
        lines: [
          { menuItemId: burgerItemId, qty: 1 },
          { menuItemId: specialItemId, qty: 1 }
        ]
      }
    });
    assert.equal(orderRes.status, 201);
    const order = orderRes.json as {
      id: string;
      lines: Array<{ id: string; stationId: string }>;
    };
    const kitchenLine = order.lines.find((l) => l.stationId === kitchenStationId)!;
    const otherLine = order.lines.find((l) => l.stationId === otherStationId)!;

    // KITCHEN and BAR cannot update OTHER station line (403)
    const kitchenOther = await apiRequest(`/api/order-lines/${otherLine.id}/status`, {
      method: "PATCH",
      cookie: kitchen.cookie,
      body: { status: "DONE" }
    });
    assert.equal(kitchenOther.status, 403);

    const barOther = await apiRequest(`/api/order-lines/${otherLine.id}/status`, {
      method: "PATCH",
      cookie: bar.cookie,
      body: { status: "DONE" }
    });
    assert.equal(barOther.status, 403);

    // ADMIN can update OTHER station line
    const adminOther = await apiRequest(`/api/order-lines/${otherLine.id}/status`, {
      method: "PATCH",
      cookie: admin.cookie,
      body: { status: "DONE" }
    });
    assert.equal(adminOther.status, 200);
    assert.equal((adminOther.json as { order: { status: string } }).order.status, "OPEN");

    // Completing the remaining kitchen line transitions order to DONE
    const kitchenDone = await apiRequest(`/api/order-lines/${kitchenLine.id}/status`, {
      method: "PATCH",
      cookie: kitchen.cookie,
      body: { status: "DONE" }
    });
    assert.equal(kitchenDone.status, 200);
    assert.equal((kitchenDone.json as { order: { status: string } }).order.status, "DONE");

    // Undo (DONE -> IN_PROGRESS) reopens the order back to OPEN
    const undoRes = await apiRequest(`/api/order-lines/${kitchenLine.id}/status`, {
      method: "PATCH",
      cookie: kitchen.cookie,
      body: { status: "IN_PROGRESS" }
    });
    assert.equal(undoRes.status, 200);
    assert.equal((undoRes.json as { order: { status: string } }).order.status, "OPEN");

    // All lines CANCELED transitions order to CANCELED
    const singleOrderRes = await apiRequest("/api/orders", {
      method: "POST",
      cookie: waiter1.cookie,
      body: { tableId: table1Id, lines: [{ menuItemId: beerItemId, qty: 1 }] }
    });
    const singleOrder = singleOrderRes.json as { id: string; lines: Array<{ id: string }> };
    const cancelLine = await apiRequest(`/api/order-lines/${singleOrder.lines[0]!.id}/status`, {
      method: "PATCH",
      cookie: bar.cookie,
      body: { status: "CANCELED" }
    });
    assert.equal(cancelLine.status, 200);
    assert.equal((cancelLine.json as { order: { status: string } }).order.status, "CANCELED");
  });
});

describe("Role isolation, menu filtering, user PATCH & Prisma error mapping", () => {
  it("enforces role scoping and price/table stripping across orders, bootstrap, and board", async () => {
    const waiter1 = await loginAs("WaiterOne", "1111");
    const waiter3 = await loginAs("WaiterThree", "6666");
    const kitchen = await loginAs("KitchenOne", "4444");
    const cashier = await loginAs("CashierOne", "3333");
    const admin = await loginAs("AdminOne", "0000");

    // WaiterThree creates an OPEN kitchen order
    const w3OrderRes = await apiRequest("/api/orders", {
      method: "POST",
      cookie: waiter3.cookie,
      body: { tableId: table1Id, lines: [{ menuItemId: burgerItemId, qty: 1 }] }
    });
    assert.equal(w3OrderRes.status, 201);
    const w3OrderId = (w3OrderRes.json as { id: string }).id;

    // KITCHEN-only user gets 403 on GET /api/orders
    const kitchenOrders = await apiRequest("/api/orders", { cookie: kitchen.cookie });
    assert.equal(kitchenOrders.status, 403);

    // WAITER-only user only sees their own orders even without ?mine=1, and prices are stripped
    const w1OrdersRes = await apiRequest("/api/orders", { cookie: waiter1.cookie });
    assert.equal(w1OrdersRes.status, 200);
    const w1Orders = w1OrdersRes.json as Array<{
      id: string;
      createdById: string;
      lines: Array<{ unitPriceCents?: number; menuItem: { priceCents?: number } }>;
    }>;
    assert.ok(w1Orders.length > 0);
    assert.equal(w1Orders.some((o) => o.id === w3OrderId), false);
    for (const o of w1Orders) {
      assert.equal(o.createdById, waiter1Id);
      for (const l of o.lines) {
        assert.equal("unitPriceCents" in l, false);
        assert.equal("priceCents" in l.menuItem, false);
      }
    }

    // Bootstrap strips priceCents for WAITER, keeps it for CASHIER
    const waiterBootstrap = await apiRequest("/api/bootstrap", { cookie: waiter1.cookie });
    assert.equal(waiterBootstrap.status, 200);
    const wItems = (waiterBootstrap.json as { items: Array<Record<string, unknown>> }).items;
    assert.ok(wItems.length > 0);
    assert.equal("priceCents" in wItems[0]!, false);

    const cashierBootstrap = await apiRequest("/api/bootstrap", { cookie: cashier.cookie });
    assert.equal(cashierBootstrap.status, 200);
    const cItems = (cashierBootstrap.json as { items: Array<Record<string, unknown>> }).items;
    assert.equal(typeof cItems[0]?.priceCents, "number");

    // Board omits table and strips prices for KITCHEN, includes them for ADMIN
    const kitchenBoard = await apiRequest("/api/board?stationType=KITCHEN", { cookie: kitchen.cookie });
    assert.equal(kitchenBoard.status, 200);
    const kTickets = kitchenBoard.json as Array<Record<string, unknown> & { lines: Array<Record<string, unknown> & { menuItem: Record<string, unknown> }> }>;
    assert.ok(kTickets.length > 0);
    assert.equal("table" in kTickets[0]!, false);
    assert.equal("unitPriceCents" in kTickets[0]!.lines[0]!, false);
    assert.equal("priceCents" in kTickets[0]!.lines[0]!.menuItem, false);

    const adminBoard = await apiRequest("/api/board?stationType=KITCHEN", { cookie: admin.cookie });
    assert.equal(adminBoard.status, 200);
    const aTickets = adminBoard.json as Array<Record<string, unknown> & { lines: Array<Record<string, unknown> & { menuItem: Record<string, unknown> }> }>;
    assert.ok(aTickets.length > 0);
    assert.ok(aTickets[0]?.table);
    assert.equal(typeof aTickets[0]?.lines[0]?.unitPriceCents, "number");
    assert.equal(typeof aTickets[0]?.lines[0]?.menuItem.priceCents, "number");
  });

  it("supports includeInactive=1 and includeSoldOut=1 on GET /api/menu/items", async () => {
    const admin = await loginAs("AdminOne", "0000");

    const activeOnly = await apiRequest("/api/menu/items", { cookie: admin.cookie });
    assert.equal(activeOnly.status, 200);
    const activeIds = (activeOnly.json as Array<{ id: string }>).map((i) => i.id);
    assert.equal(activeIds.includes(inactiveItemId), false);
    assert.equal(activeIds.includes(soldOutItemId), false);

    const withAll = await apiRequest("/api/menu/items?includeSoldOut=1&includeInactive=1", {
      cookie: admin.cookie
    });
    assert.equal(withAll.status, 200);
    const allIds = (withAll.json as Array<{ id: string }>).map((i) => i.id);
    assert.equal(allIds.includes(inactiveItemId), true);
    assert.equal(allIds.includes(soldOutItemId), true);
  });

  it("supports PATCH /api/users/:id for active, deduplicated roles, and PIN update", async () => {
    const admin = await loginAs("AdminOne", "0000");

    const created = await apiRequest("/api/users", {
      method: "POST",
      cookie: admin.cookie,
      body: { name: "PatchTarget", roles: ["WAITER"], pin: "1234" }
    });
    assert.equal(created.status, 201);
    const targetId = (created.json as { id: string }).id;

    // Update roles (with duplicates) and PIN
    const patched = await apiRequest(`/api/users/${targetId}`, {
      method: "PATCH",
      cookie: admin.cookie,
      body: { roles: ["CASHIER", "WAITER", "CASHIER"], pin: "7890" }
    });
    assert.equal(patched.status, 200);
    const patchedUser = patched.json as { active: boolean; roles: string[] };
    assert.equal(patchedUser.active, true);
    assert.deepEqual([...patchedUser.roles].sort(), ["CASHIER", "WAITER"]);

    // Old PIN rejected, new PIN succeeds
    const oldPin = await apiRequest("/api/auth/login", {
      method: "POST",
      body: { name: "PatchTarget", pin: "1234" }
    });
    assert.equal(oldPin.status, 401);

    const newPin = await apiRequest("/api/auth/login", {
      method: "POST",
      body: { name: "PatchTarget", pin: "7890" }
    });
    assert.equal(newPin.status, 200);

    // Deactivate user
    const deactivated = await apiRequest(`/api/users/${targetId}`, {
      method: "PATCH",
      cookie: admin.cookie,
      body: { active: false }
    });
    assert.equal(deactivated.status, 200);
    assert.equal((deactivated.json as { active: boolean }).active, false);
  });

  it("maps Prisma P2002 to 409 Conflict and P2025 to 404 Not Found", async () => {
    const admin = await loginAs("AdminOne", "0000");

    // Duplicate table name -> P2002 -> 409
    const dupTable = await apiRequest("/api/tables", {
      method: "POST",
      cookie: admin.cookie,
      body: { name: "Table 1" }
    });
    assert.equal(dupTable.status, 409);
    assert.deepEqual(dupTable.json, { error: "Already exists" });

    // Non-existent record update -> P2025 -> 404
    const missingTable = await apiRequest("/api/tables/does-not-exist", {
      method: "PATCH",
      cookie: admin.cookie,
      body: { name: "Ghost" }
    });
    assert.equal(missingTable.status, 404);
    assert.deepEqual(missingTable.json, { error: "Not found" });

    const missingUser = await apiRequest("/api/users/does-not-exist", {
      method: "PATCH",
      cookie: admin.cookie,
      body: { active: false }
    });
    assert.equal(missingUser.status, 404);
    assert.deepEqual(missingUser.json, { error: "Not found" });
  });
});

describe("Migration backfill & production SPA fallback", () => {
  it("backfills OrderLine.unitPriceCents from MenuItem.priceCents during migration", () => {
    const migDbPath = path.join(tmpDir, "migration-backfill.db");
    // Apply first 3 migrations (before unitPriceCents column existed)
    applyMigrations(migDbPath, 3);

    const db = new Database(migDbPath);
    try {
      db.exec(`
        INSERT INTO "Table" ("id", "name", "active", "updatedAt") VALUES ('t1', 'T1', 1, CURRENT_TIMESTAMP);
        INSERT INTO "Station" ("id", "name", "type", "active", "updatedAt") VALUES ('s1', 'Kitchen', 'KITCHEN', 1, CURRENT_TIMESTAMP);
        INSERT INTO "MenuCategory" ("id", "name", "sortOrder", "active", "updatedAt") VALUES ('c1', 'Food', 1, 1, CURRENT_TIMESTAMP);
        INSERT INTO "MenuItem" ("id", "name", "priceCents", "soldOut", "active", "updatedAt", "categoryId", "stationId")
          VALUES ('m1', 'Schnitzel', 1390, 0, 1, CURRENT_TIMESTAMP, 'c1', 's1');
        INSERT INTO "Order" ("id", "status", "paymentStatus", "updatedAt", "tableId", "createdByName")
          VALUES ('o1', 'OPEN', 'UNPAID', CURRENT_TIMESTAMP, 't1', 'Waiter');
        INSERT INTO "OrderLine" ("id", "qty", "status", "updatedAt", "orderId", "menuItemId", "stationId")
          VALUES ('l1', 2, 'OPEN', CURRENT_TIMESTAMP, 'o1', 'm1', 's1');
      `);
    } finally {
      db.close();
    }

    // Apply the 4th migration (unitPriceCents + backfill)
    const folders = fs
      .readdirSync(migrationsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    const fourthSql = fs.readFileSync(path.join(migrationsDir, folders[3]!, "migration.sql"), "utf8");

    const db2 = new Database(migDbPath);
    try {
      db2.exec(fourthSql);
      const row = db2.prepare(`SELECT "unitPriceCents" FROM "OrderLine" WHERE "id" = 'l1'`).get() as {
        unitPriceCents: number;
      };
      assert.equal(row.unitPriceCents, 1390);
    } finally {
      db2.close();
    }
  });

  it("serves SPA index.html via sendFile in production mode and forwards missing-file errors cleanly", async () => {
    const spaDir = path.join(tmpDir, "web-dist");
    fs.mkdirSync(spaDir, { recursive: true });
    fs.writeFileSync(path.join(spaDir, "index.html"), "<!doctype html><html><body>FestFlow SPA</body></html>");

    const prodServer = await createServer({ mode: "production", webDistDir: spaDir });
    await new Promise<void>((resolve) => {
      prodServer.server.listen(0, "127.0.0.1", () => resolve());
    });

    try {
      const addr = prodServer.server.address();
      assert.ok(addr && typeof addr === "object");
      const prodUrl = `http://127.0.0.1:${addr.port}`;

      const okRes = await fetch(`${prodUrl}/waiter`);
      assert.equal(okRes.status, 200);
      assert.match(await okRes.text(), /FestFlow SPA/);

      // Remove index.html -> sendFile error should be caught by errorHandler (500 JSON, no crash)
      fs.unlinkSync(path.join(spaDir, "index.html"));
      const missingRes = await fetch(`${prodUrl}/waiter`);
      assert.equal(missingRes.status, 500);
      assert.deepEqual(await missingRes.json(), { error: "Internal server error" });
    } finally {
      await prodServer.close();
    }
  });
});

describe("Public network discovery endpoint", () => {
  it("returns bound ephemeral port and valid NetworkInfo shape without authentication", async () => {
    const addr = testServer.server.address();
    assert.ok(addr && typeof addr === "object");

    const { res, status, json } = await apiRequest("/api/network-info");
    assert.equal(status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");

    const info = json as {
      port: number;
      hostname: string;
      primaryUrl: string | null;
      primaryLoginUrl: string | null;
      urls: Array<{
        address: string;
        interfaceName: string;
        url: string;
        loginUrl: string;
        isPreferred: boolean;
      }>;
    };

    assert.equal(info.port, addr.port);
    assert.equal(info.hostname, os.hostname());
    assert.ok(Array.isArray(info.urls));

    if (info.urls.length === 0) {
      assert.equal(info.primaryUrl, null);
      assert.equal(info.primaryLoginUrl, null);
    } else {
      const first = info.urls[0]!;
      assert.equal(first.isPreferred, true);
      assert.equal(info.primaryUrl, first.url);
      assert.equal(info.primaryLoginUrl, first.loginUrl);

      const expectedSuffix = addr.port === 80 ? "" : `:${addr.port}`;
      const seen = new Set<string>();
      for (const [index, entry] of info.urls.entries()) {
        assert.equal(typeof entry.address, "string");
        assert.equal(typeof entry.interfaceName, "string");
        assert.equal(entry.address.startsWith("127."), false);
        assert.equal(entry.address.startsWith("169.254."), false);
        assert.notEqual(entry.address, "0.0.0.0");
        assert.equal(seen.has(entry.address), false, `Duplicate address ${entry.address}`);
        seen.add(entry.address);
        assert.equal(entry.url, `http://${entry.address}${expectedSuffix}`);
        assert.equal(entry.loginUrl, `${entry.url}/login`);
        assert.equal(entry.isPreferred, index === 0);
      }
    }
  });
});
