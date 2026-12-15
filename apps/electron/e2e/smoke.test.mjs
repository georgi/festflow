import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  createTempUserDataDir,
  ensureEnglishLocale,
  fetchHealth,
  launchPackagedApp,
  removeDirSafe,
} from "./helpers.mjs";

function fetchNetworkInfo(port, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/api/network-info",
        headers: { Accept: "application/json" },
        timeout: timeoutMs,
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => {
          let body = raw;
          try {
            body = JSON.parse(raw);
          } catch {
            // Keep raw text if not valid JSON
          }
          resolve({ status: res.statusCode ?? 0, body });
        });
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Network info request timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
  });
}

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

    // 2b. Verify GET /api/network-info returns 200 with valid NetworkInfo payload
    const networkInfo = await fetchNetworkInfo(port);
    assert.equal(
      networkInfo.status,
      200,
      `Expected /api/network-info HTTP 200, got ${networkInfo.status}`
    );
    assert.ok(
      networkInfo.body && typeof networkInfo.body === "object",
      `Expected /api/network-info JSON object, got ${JSON.stringify(networkInfo.body)}`
    );
    assert.equal(
      networkInfo.body.port,
      port,
      `Expected /api/network-info port ${port}, got ${networkInfo.body.port}`
    );
    assert.equal(
      typeof networkInfo.body.hostname,
      "string",
      `Expected /api/network-info hostname string, got ${typeof networkInfo.body.hostname}`
    );
    assert.ok(
      Array.isArray(networkInfo.body.urls),
      `Expected /api/network-info urls array, got ${JSON.stringify(networkInfo.body.urls)}`
    );
    assert.ok(
      networkInfo.body.primaryUrl === null ||
        typeof networkInfo.body.primaryUrl === "string",
      `Expected primaryUrl to be string or null, got ${JSON.stringify(networkInfo.body.primaryUrl)}`
    );
    assert.ok(
      networkInfo.body.primaryLoginUrl === null ||
        typeof networkInfo.body.primaryLoginUrl === "string",
      `Expected primaryLoginUrl to be string or null, got ${JSON.stringify(networkInfo.body.primaryLoginUrl)}`
    );
    for (const entry of networkInfo.body.urls) {
      assert.equal(typeof entry.address, "string");
      assert.ok(entry.address.length > 0);
      assert.equal(typeof entry.interfaceName, "string");
      assert.equal(typeof entry.url, "string");
      assert.ok(entry.url.startsWith("http://"));
      assert.equal(typeof entry.loginUrl, "string");
      assert.ok(entry.loginUrl.endsWith("/login"));
      assert.equal(typeof entry.isPreferred, "boolean");
    }
    const hasLanUrls = networkInfo.body.urls.length > 0;
    console.log(
      `[smoke] /api/network-info returned 200 (port=${networkInfo.body.port}, urls=${networkInfo.body.urls.length})`
    );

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

    // 4b. Verify QR onboarding card renders and dialog opens/closes cleanly
    const connectCard = window.locator('[data-testid="connect-devices-card"]');
    await connectCard.waitFor({ state: "visible", timeout: 15000 });

    if (hasLanUrls) {
      const qrSvg = connectCard.locator('[data-testid="qr-code-svg"]');
      await qrSvg.waitFor({ state: "visible", timeout: 15000 });
      const qrPath = await qrSvg.locator("path").getAttribute("d");
      assert.ok(
        qrPath && qrPath.length > 10,
        "Expected offline QR code SVG path to contain encoded modules"
      );
      console.log("[smoke] Verified offline QR code SVG rendered on home screen");
    } else {
      await connectCard
        .locator('[data-testid="connect-devices-offline"]')
        .waitFor({ state: "visible", timeout: 15000 });
      console.log("[smoke] Verified offline Wi-Fi hint rendered on home screen (no LAN IPv4)");
    }

    const openDialogButton = connectCard.locator('[data-testid="open-connect-dialog"]');
    await openDialogButton.waitFor({ state: "visible", timeout: 10000 });
    await openDialogButton.click();

    const connectDialog = window.locator('[data-testid="connect-devices-dialog"]');
    await connectDialog.waitFor({ state: "visible", timeout: 10000 });

    if (hasLanUrls) {
      await connectDialog
        .locator('[data-testid="qr-code-dialog-svg"]')
        .waitFor({ state: "visible", timeout: 10000 });
    } else {
      await connectDialog
        .locator('[data-testid="connect-devices-dialog-offline"]')
        .waitFor({ state: "visible", timeout: 10000 });
    }

    await window.keyboard.press("Escape");
    await connectDialog.waitFor({ state: "hidden", timeout: 10000 });
    console.log("[smoke] Verified QR connect dialog opened and closed cleanly");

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
