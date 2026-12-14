import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  createTempUserDataDir,
  ensureEnglishLocale,
  launchPackagedApp,
  removeDirSafe,
} from "./helpers.mjs";

const ALL_ROLES = ["WAITER", "CASHIER", "KITCHEN", "BAR", "ADMIN"];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isExpectedAuthCheck401(entry) {
  return entry.url.includes("/api/auth/me") && entry.text.includes("401");
}

function assertNoRuntimeErrors(session, phase) {
  assert.equal(
    session.pageErrors.length,
    0,
    `[${phase}] Unexpected pageerror events:\n${session.pageErrors.join("\n")}`
  );

  const unexpectedConsoleErrors = session.getUnexpectedConsoleErrors(
    isExpectedAuthCheck401
  );
  assert.equal(
    unexpectedConsoleErrors.length,
    0,
    `[${phase}] Unexpected console.error events:\n${unexpectedConsoleErrors
      .map((e) => `${e.text} [${e.url}]`)
      .join("\n")}`
  );
}

async function loginAs(window, userName, pin) {
  await window.waitForURL(/\/login/, { timeout: 15000 });

  const userCard = window.locator("button", {
    has: window.locator("div.font-medium", {
      hasText: new RegExp(`^${escapeRegExp(userName)}$`),
    }),
  });
  await userCard.waitFor({ state: "visible", timeout: 15000 });
  await userCard.click();

  const pinInput = window.locator("#pin");
  await pinInput.waitFor({ state: "visible", timeout: 10000 });
  await pinInput.fill(pin);

  await window.getByRole("button", { name: "Login", exact: true }).click();
}

async function switchUser(window) {
  const switchLink = window.getByRole("link", { name: "Switch", exact: true });
  await switchLink.waitFor({ state: "visible", timeout: 15000 });
  await switchLink.click();
  await window.waitForURL(/\/login/, { timeout: 15000 });
}

async function createUserInAdmin(window, { name, pin, roles }) {
  const usersSection = window.locator("section").filter({
    has: window.getByRole("heading", { level: 2, name: "Users", exact: true }),
  });

  await usersSection.getByPlaceholder("Name", { exact: true }).fill(name);
  await usersSection.getByPlaceholder("PIN", { exact: true }).fill(pin);

  for (const role of ALL_ROLES) {
    const checkbox = usersSection
      .locator("label", { hasText: new RegExp(`^${role}$`) })
      .locator('input[type="checkbox"]');
    await checkbox.setChecked(roles.includes(role));
  }

  await usersSection.getByRole("button", { name: "Add user", exact: true }).click();

  const createdRow = usersSection.locator("li", {
    has: window.locator("div.font-medium", {
      hasText: new RegExp(`^${escapeRegExp(name)}$`),
    }),
  });
  await createdRow.waitFor({ state: "visible", timeout: 15000 });
}

async function runE2ETest() {
  const userDataDir = createTempUserDataDir("festflow-e2e-");
  let session = null;

  try {
    // =========================================================================
    // Launch 1: Full Admin -> Waiter -> Kitchen -> Cashier flow
    // =========================================================================
    session = await launchPackagedApp({ userDataDir });
    const { window } = session;

    await window.locator("h1").waitFor({ state: "visible", timeout: 15000 });
    await ensureEnglishLocale(window);

    const secretPath = path.join(userDataDir, "session.secret");
    assert.ok(fs.existsSync(secretPath), `Missing session.secret at ${secretPath}`);
    const initialSecret = fs.readFileSync(secretPath, "utf8").trim();
    assert.ok(initialSecret.length >= 32, "Expected valid session.secret");

    // -------------------------------------------------------------------------
    // 1. Admin setup
    // -------------------------------------------------------------------------
    console.log("[e2e] Step 1: Admin setup");
    await window.locator('a[href="/admin"]').click();
    await window.waitForURL(/\/login/, { timeout: 15000 });
    await loginAs(window, "Admin", "0000");
    await window.waitForURL(/\/admin/, { timeout: 15000 });

    // Wait for seeded admin data to finish loading
    await window.getByText("Table 1", { exact: true }).waitFor({
      state: "visible",
      timeout: 15000,
    });
    await window.getByText("Burger", { exact: true }).waitFor({
      state: "visible",
      timeout: 15000,
    });

    // Create Waiter, Kitchen, and Cashier users
    await createUserInAdmin(window, {
      name: "E2EWaiter",
      pin: "1234",
      roles: ["WAITER"],
    });
    await createUserInAdmin(window, {
      name: "E2EKitchen",
      pin: "2345",
      roles: ["KITCHEN"],
    });
    await createUserInAdmin(window, {
      name: "E2ECashier",
      pin: "3456",
      roles: ["CASHIER"],
    });
    console.log("[e2e] Created E2EWaiter, E2EKitchen, E2ECashier");

    // Create a new table: Table E2E
    const setupSection = window.locator("section").filter({
      has: window.getByRole("heading", { level: 2, name: "Setup", exact: true }),
    });
    const tableInput = setupSection.getByPlaceholder("Table name", { exact: true });
    await tableInput.fill("Table E2E");
    await tableInput
      .locator("..")
      .getByRole("button", { name: "Add", exact: true })
      .click();

    await setupSection
      .locator("li", { hasText: "Table E2E" })
      .waitFor({ state: "visible", timeout: 15000 });
    console.log("[e2e] Created Table E2E");

    // Create a new menu item: Pretzel, price 4.50, Food, Kitchen
    const menuSection = window.locator("section").filter({
      has: window.getByRole("heading", { level: 2, name: "Menu", exact: true }),
    });
    await menuSection.getByPlaceholder("Item name", { exact: true }).fill("Pretzel");
    await menuSection
      .getByPlaceholder("Price (EUR), e.g. 9.50", { exact: true })
      .fill("4.50");

    const menuSelects = menuSection.getByRole("combobox");
    await menuSelects.nth(0).click();
    await window.getByRole("option", { name: "Food", exact: true }).click();

    await menuSelects.nth(1).click();
    await window.getByRole("option", { name: "Kitchen", exact: true }).click();

    await menuSection.getByRole("button", { name: "Add item", exact: true }).click();

    const pretzelAdminItem = menuSection.locator("li", { hasText: "Pretzel" });
    await pretzelAdminItem.waitFor({ state: "visible", timeout: 15000 });
    const pretzelAdminText = (await pretzelAdminItem.textContent()) ?? "";
    assert.match(
      pretzelAdminText,
      /4[.,]50/,
      `Expected Pretzel price matching /4[.,]50/ in Admin UI, got: ${pretzelAdminText}`
    );
    console.log("[e2e] Created Pretzel (4.50, Food, Kitchen)");

    // -------------------------------------------------------------------------
    // 2. Waiter ordering
    // -------------------------------------------------------------------------
    console.log("[e2e] Step 2: Waiter ordering");
    await switchUser(window);
    await loginAs(window, "E2EWaiter", "1234");
    await window.waitForURL(/\/waiter/, { timeout: 15000 });

    const tableButton = window.locator("button", {
      has: window.locator("div.font-medium", { hasText: /^Table E2E$/ }),
    });
    await tableButton.waitFor({ state: "visible", timeout: 15000 });
    await tableButton.click();

    await window
      .locator("h1", { hasText: "Table E2E" })
      .waitFor({ state: "visible", timeout: 10000 });

    const pretzelButton = window.locator("button", {
      has: window.locator("div.font-medium", { hasText: /^Pretzel$/ }),
    });
    await pretzelButton.waitFor({ state: "visible", timeout: 15000 });
    await pretzelButton.click();

    // Assert qty is 1 (verifying no double-increment)
    const cartAside = window.locator("aside");
    const cartItem = cartAside.locator("li", { hasText: "Pretzel" });
    await cartItem.waitFor({ state: "visible", timeout: 10000 });
    assert.equal(
      await cartAside.locator("li").count(),
      1,
      "Expected exactly 1 item in cart"
    );
    const cartQtyText = (await cartItem.locator(".min-w-10").textContent())?.trim();
    assert.equal(
      cartQtyText,
      "1",
      `Expected Pretzel cart quantity to be 1 after single click, got: ${cartQtyText}`
    );

    // Send order and confirm dialog
    await cartAside.getByRole("button", { name: "Send order", exact: true }).click();
    const confirmDialog = window.getByRole("dialog");
    await confirmDialog.waitFor({ state: "visible", timeout: 10000 });
    await confirmDialog
      .getByRole("button", { name: "Send order", exact: true })
      .click();
    await confirmDialog.waitFor({ state: "hidden", timeout: 10000 });

    // Assert order appears in "My orders" with status "open"
    const myOrdersCard = window
      .locator("div.rounded-xl.border.bg-card")
      .filter({ hasText: "My orders" });
    const waiterOrderCard = myOrdersCard
      .locator("div.rounded-xl.border")
      .filter({ hasText: "Table E2E" })
      .filter({ hasText: "1× Pretzel" });
    await waiterOrderCard.waitFor({ state: "visible", timeout: 15000 });
    const waiterOrderText = (await waiterOrderCard.textContent()) ?? "";
    assert.ok(
      waiterOrderText.includes("open"),
      `Expected status "open" in My orders, got: ${waiterOrderText}`
    );
    console.log("[e2e] Waiter submitted Pretzel order for Table E2E (status: open)");

    // -------------------------------------------------------------------------
    // 3. Kitchen preparation
    // -------------------------------------------------------------------------
    console.log("[e2e] Step 3: Kitchen preparation");
    await switchUser(window);
    await loginAs(window, "E2EKitchen", "2345");
    await window.waitForURL(/\/kitchen/, { timeout: 15000 });

    const kitchenTicket = window
      .locator("main div.rounded-xl.border.bg-card")
      .filter({ hasText: "Pretzel" });
    await kitchenTicket.waitFor({ state: "visible", timeout: 15000 });

    const ticketText = (await kitchenTicket.textContent()) ?? "";
    assert.ok(
      ticketText.includes("1× Pretzel"),
      `Expected "1× Pretzel" on Kitchen ticket, got: ${ticketText}`
    );
    assert.ok(
      ticketText.includes("E2EWaiter"),
      `Expected waiter name "E2EWaiter" on Kitchen ticket, got: ${ticketText}`
    );
    assert.ok(
      !ticketText.includes("Table E2E"),
      `Kitchen board must NOT display table names, got: ${ticketText}`
    );
    assert.ok(
      !ticketText.includes("€") && !/4[.,]50/.test(ticketText),
      `Kitchen board must NOT display prices, got: ${ticketText}`
    );

    // Move to "In progress"
    await kitchenTicket
      .getByRole("button", { name: "In progress", exact: true })
      .click();
    await kitchenTicket
      .locator("li", { hasText: "Pretzel" })
      .getByText("in progress", { exact: true })
      .waitFor({ state: "visible", timeout: 15000 });

    // Move to "Mark done" and verify ticket clears from active board
    await kitchenTicket
      .getByRole("button", { name: "Mark done", exact: true })
      .click();
    await kitchenTicket.waitFor({ state: "hidden", timeout: 15000 });
    await window
      .getByText("No kitchen items.", { exact: true })
      .waitFor({ state: "visible", timeout: 15000 });
    console.log("[e2e] Kitchen prepared and completed Pretzel ticket");

    // -------------------------------------------------------------------------
    // 4. Cashier payment
    // -------------------------------------------------------------------------
    console.log("[e2e] Step 4: Cashier payment");
    await switchUser(window);
    await loginAs(window, "E2ECashier", "3456");
    await window.waitForURL(/\/cashier/, { timeout: 15000 });

    const cashierOrderCard = window
      .locator("main div.rounded-xl.border.bg-card")
      .filter({ hasText: "Table E2E" });
    await cashierOrderCard.waitFor({ state: "visible", timeout: 15000 });

    const cashierText = (await cashierOrderCard.textContent()) ?? "";
    assert.ok(
      cashierText.includes("Pretzel"),
      `Expected Pretzel in Cashier order card, got: ${cashierText}`
    );
    assert.match(
      cashierText,
      /4[.,]50/,
      `Expected formatted total matching /4[.,]50/ in Cashier order card, got: ${cashierText}`
    );
    assert.ok(
      cashierText.includes("€"),
      `Expected EUR symbol (€) in Cashier order card, got: ${cashierText}`
    );

    await cashierOrderCard
      .getByRole("button", { name: "Mark as Paid", exact: true })
      .click();
    await cashierOrderCard.waitFor({ state: "hidden", timeout: 15000 });
    await window
      .getByText("No open orders pending payment.", { exact: true })
      .waitFor({ state: "visible", timeout: 15000 });
    console.log("[e2e] Cashier marked Table E2E order as paid");

    assertNoRuntimeErrors(session, "run-1");

    // -------------------------------------------------------------------------
    // 5. Restart persistence
    // -------------------------------------------------------------------------
    console.log("[e2e] Step 5: Restart persistence");
    await session.close({ verifyPortClosed: true });
    session = null;

    // Relaunch with the EXACT same FESTFLOW_USER_DATA_DIR
    session = await launchPackagedApp({ userDataDir });
    const window2 = session.window;

    await window2.locator("h1").waitFor({ state: "visible", timeout: 15000 });
    await ensureEnglishLocale(window2);

    const restartedSecret = fs.readFileSync(secretPath, "utf8").trim();
    assert.equal(
      restartedSecret,
      initialSecret,
      "Expected session.secret to remain identical across app restarts"
    );

    // Navigate to Admin -> Login, verify created users persisted on login screen
    await window2.locator('a[href="/admin"]').click();
    await window2.waitForURL(/\/login/, { timeout: 15000 });

    for (const persistedUser of ["E2EWaiter", "E2EKitchen", "E2ECashier"]) {
      await window2
        .locator("button", {
          has: window2.locator("div.font-medium", {
            hasText: new RegExp(`^${persistedUser}$`),
          }),
        })
        .waitFor({ state: "visible", timeout: 15000 });
    }

    // Login as Admin and verify Table E2E, Pretzel, and E2EWaiter persisted
    await loginAs(window2, "Admin", "0000");
    await window2.waitForURL(/\/admin/, { timeout: 15000 });

    await window2
      .locator("li", { hasText: "Table E2E" })
      .waitFor({ state: "visible", timeout: 15000 });
    await window2
      .locator("li", { hasText: "Pretzel" })
      .waitFor({ state: "visible", timeout: 15000 });
    await window2
      .locator("li", { hasText: "E2EWaiter" })
      .waitFor({ state: "visible", timeout: 15000 });
    console.log("[e2e] Verified session.secret and DB records persisted across restart");

    assertNoRuntimeErrors(session, "run-2");

    await session.close({ verifyPortClosed: true });
    session = null;
    console.log("[e2e] App closed and embedded server port released cleanly");
  } catch (err) {
    if (session) {
      await session.saveFailureArtifacts("e2e", err);
      try {
        await session.close({ verifyPortClosed: false });
      } catch {
        // ignore close errors during failure teardown
      }
      session = null;
    }
    throw err;
  } finally {
    await removeDirSafe(userDataDir);
  }
}

runE2ETest()
  .then(() => {
    console.log("[e2e] PASS");
  })
  .catch((err) => {
    console.error("[e2e] FAIL:", err);
    process.exitCode = 1;
  });
