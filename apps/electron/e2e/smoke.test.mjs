import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  createTempUserDataDir,
  ensureEnglishLocale,
  fetchHealth,
  launchPackagedApp,
  removeDirSafe,
} from "./helpers.mjs";

async function runSmokeTest() {
  const userDataDir = createTempUserDataDir("festflow-smoke-");
  let session = null;

  try {
    session = await launchPackagedApp({ userDataDir });
    const { window, port, serverUrl } = session;

    // 1. Verify BrowserWindow loaded the embedded server URL
    const currentUrl = window.url();
    assert.ok(
      currentUrl.startsWith(`${serverUrl}/`),
      `Expected window URL to start with ${serverUrl}/, got: ${currentUrl}`
    );
    console.log(`[smoke] BrowserWindow loaded: ${currentUrl}`);

    // 2. Verify GET /api/health returns 200 { ok: true }
    const health = await fetchHealth(port);
    assert.equal(
      health.status,
      200,
      `Expected /api/health HTTP 200, got ${health.status}`
    );
    assert.deepEqual(
      health.body,
      { ok: true },
      `Expected /api/health body { ok: true }, got ${JSON.stringify(health.body)}`
    );
    console.log("[smoke] /api/health returned 200 { ok: true }");

    // 3. Verify festflow.db and session.secret were created in FESTFLOW_USER_DATA_DIR
    const dbPath = path.join(userDataDir, "festflow.db");
    const secretPath = path.join(userDataDir, "session.secret");

    assert.ok(fs.existsSync(dbPath), `Expected SQLite DB at ${dbPath}`);
    assert.ok(
      fs.statSync(dbPath).size > 0,
      `Expected non-empty SQLite DB at ${dbPath}`
    );

    assert.ok(fs.existsSync(secretPath), `Expected session secret at ${secretPath}`);
    const secret = fs.readFileSync(secretPath, "utf8").trim();
    assert.ok(
      secret.length >= 32,
      `Expected non-empty session secret (>=32 chars), got length ${secret.length}`
    );
    console.log("[smoke] Verified festflow.db and session.secret in FESTFLOW_USER_DATA_DIR");

    // 4. Verify rendered UI displays FestFlow role cards (Waiter, Kitchen, Bar, Cashier, Admin)
    await window.locator("h1").waitFor({ state: "visible", timeout: 15000 });
    await ensureEnglishLocale(window);

    const headingText = (await window.locator("h1").textContent())?.trim();
    assert.equal(
      headingText,
      "FestFlow",
      `Expected heading "FestFlow", got "${headingText}"`
    );

    const expectedRoles = [
      { href: "/waiter", label: "Waiter" },
      { href: "/kitchen", label: "Kitchen" },
      { href: "/bar", label: "Bar" },
      { href: "/cashier", label: "Cashier" },
      { href: "/admin", label: "Admin" },
    ];

    for (const { href, label } of expectedRoles) {
      const card = window.locator(`a[href="${href}"]`);
      await card.waitFor({ state: "visible", timeout: 15000 });
      const text = (await card.textContent())?.trim();
      assert.equal(
        text,
        label,
        `Expected role card ${href} to display "${label}", got "${text}"`
      );
    }
    console.log("[smoke] Verified all 5 FestFlow role cards rendered cleanly");

    // 5. Verify zero uncaught pageerror or console.error events
    assert.equal(
      session.pageErrors.length,
      0,
      `Unexpected pageerror events:\n${session.pageErrors.join("\n")}`
    );
    assert.equal(
      session.consoleErrors.length,
      0,
      `Unexpected console.error events:\n${session.consoleErrors
        .map((e) => `${e.text} [${e.url}]`)
        .join("\n")}`
    );
    console.log("[smoke] Zero pageerror and zero console.error events");

    // 6. Close the app and verify the embedded server shuts down cleanly
    await session.close({ verifyPortClosed: true });
    session = null;
    console.log("[smoke] App closed and embedded server port released cleanly");
  } catch (err) {
    if (session) {
      await session.saveFailureArtifacts("smoke", err);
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

runSmokeTest()
  .then(() => {
    console.log("[smoke] PASS");
  })
  .catch((err) => {
    console.error("[smoke] FAIL:", err);
    process.exitCode = 1;
  });
