const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");

const PIN_KEYLEN = 32;
const PIN_SCRYPT_N = 16384;
const PIN_SCRYPT_R = 8;
const PIN_SCRYPT_P = 1;

/**
 * Hash a PIN using the exact scrypt format verified by apps/server/src/auth/pin.ts:
 * scrypt$16384$8$1$<saltB64>$<keyB64>
 */
function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const derivedKey = crypto.scryptSync(pin, salt, PIN_KEYLEN, {
    N: PIN_SCRYPT_N,
    r: PIN_SCRYPT_R,
    p: PIN_SCRYPT_P,
  });

  return `scrypt$${PIN_SCRYPT_N}$${PIN_SCRYPT_R}$${PIN_SCRYPT_P}$${salt.toString("base64")}$${derivedKey.toString("base64")}`;
}

/**
 * Read or create a persistent 32-byte random hex session secret in userDataDir.
 */
function ensureSessionSecret(userDataDir) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const secretPath = path.join(userDataDir, "session.secret");

  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, "utf-8").trim();
    if (existing.length > 0) {
      if (process.platform !== "win32") {
        try {
          fs.chmodSync(secretPath, 0o600);
        } catch {
          // Ignore chmod errors on filesystems that do not support POSIX modes
        }
      }
      return existing;
    }
  }

  const secret = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(secretPath, `${secret}\n`, {
    encoding: "utf-8",
    mode: 0o600,
  });

  if (process.platform !== "win32") {
    try {
      fs.chmodSync(secretPath, 0o600);
    } catch {
      // Ignore chmod errors on filesystems that do not support POSIX modes
    }
  }

  return secret;
}

function loadBetterSqlite3(serverRoot) {
  const serverPkgPath = path.join(serverRoot, "package.json");
  const serverRequire = createRequire(serverPkgPath);
  return serverRequire("better-sqlite3");
}

function listMigrationDirs(migrationsDir) {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Prisma migrations directory not found: ${migrationsDir}`);
  }

  return fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => {
      if (!entry.isDirectory()) return false;
      const sqlPath = path.join(migrationsDir, entry.name, "migration.sql");
      return fs.existsSync(sqlPath);
    })
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function seedDefaultData(db) {
  const now = new Date().toISOString();

  const findStation = db.prepare(`SELECT "id" FROM "Station" WHERE "name" = ?`);
  const insertStation = db.prepare(
    `INSERT INTO "Station" ("id", "name", "type", "active", "createdAt", "updatedAt")
     VALUES (?, ?, ?, 1, ?, ?)`
  );

  function ensureStation(name, type) {
    const existing = findStation.get(name);
    if (existing) return existing.id;
    const id = crypto.randomUUID();
    insertStation.run(id, name, type, now, now);
    return id;
  }

  const findCategory = db.prepare(`SELECT "id" FROM "MenuCategory" WHERE "name" = ?`);
  const insertCategory = db.prepare(
    `INSERT INTO "MenuCategory" ("id", "name", "sortOrder", "active", "createdAt", "updatedAt")
     VALUES (?, ?, ?, 1, ?, ?)`
  );

  function ensureCategory(name, sortOrder) {
    const existing = findCategory.get(name);
    if (existing) return existing.id;
    const id = crypto.randomUUID();
    insertCategory.run(id, name, sortOrder, now, now);
    return id;
  }

  const insertItem = db.prepare(
    `INSERT OR IGNORE INTO "MenuItem" ("id", "name", "priceCents", "soldOut", "active", "createdAt", "updatedAt", "categoryId", "stationId")
     VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`
  );

  const insertTable = db.prepare(
    `INSERT OR IGNORE INTO "Table" ("id", "name", "active", "createdAt", "updatedAt")
     VALUES (?, ?, 1, ?, ?)`
  );

  const insertUser = db.prepare(
    `INSERT INTO "User" ("id", "name", "pinHash", "active", "createdAt", "updatedAt")
     VALUES (?, ?, ?, 1, ?, ?)`
  );

  const insertUserRole = db.prepare(
    `INSERT INTO "UserRole" ("id", "userId", "role")
     VALUES (?, ?, ?)`
  );

  const kitchenId = ensureStation("Kitchen", "KITCHEN");
  const barId = ensureStation("Bar", "BAR");

  const foodId = ensureCategory("Food", 1);
  const drinksId = ensureCategory("Drinks", 2);

  const sampleItems = [
    { name: "Burger", priceCents: 950, soldOut: 0, categoryId: foodId, stationId: kitchenId },
    { name: "Fries", priceCents: 350, soldOut: 0, categoryId: foodId, stationId: kitchenId },
    { name: "Salad", priceCents: 600, soldOut: 0, categoryId: foodId, stationId: kitchenId },
    { name: "Beer", priceCents: 450, soldOut: 0, categoryId: drinksId, stationId: barId },
    { name: "Water", priceCents: 200, soldOut: 0, categoryId: drinksId, stationId: barId },
  ];

  for (const item of sampleItems) {
    insertItem.run(
      crypto.randomUUID(),
      item.name,
      item.priceCents,
      item.soldOut,
      now,
      now,
      item.categoryId,
      item.stationId
    );
  }

  for (const tableName of ["Table 1", "Table 2", "Table 3", "Table 4"]) {
    insertTable.run(crypto.randomUUID(), tableName, now, now);
  }

  const adminId = crypto.randomUUID();
  const adminPinHash = hashPin("0000");
  insertUser.run(adminId, "Admin", adminPinHash, now, now);
  insertUserRole.run(crypto.randomUUID(), adminId, "ADMIN");
}

/**
 * Apply all pending SQLite migrations from <serverRoot>/prisma/migrations
 * idempotently (compatible with Prisma's _prisma_migrations table), and seed
 * default records if the User table is empty.
 */
function bootstrapDatabase({ dbPath, serverRoot, Database } = {}) {
  if (!dbPath) {
    throw new Error("dbPath is required");
  }
  if (!serverRoot) {
    throw new Error("serverRoot is required");
  }

  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const migrationsDir = path.join(serverRoot, "prisma", "migrations");
  const migrationDirs = listMigrationDirs(migrationsDir);

  const BetterSqlite3 = Database || loadBetterSqlite3(serverRoot);
  const db = new BetterSqlite3(dbPath);

  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
        "id" TEXT PRIMARY KEY NOT NULL,
        "checksum" TEXT NOT NULL,
        "finished_at" DATETIME,
        "migration_name" TEXT NOT NULL,
        "logs" TEXT,
        "rolled_back_at" DATETIME,
        "started_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "applied_steps_count" INTEGER UNSIGNED NOT NULL DEFAULT 0
      );
    `);

    const appliedRows = db
      .prepare(
        `SELECT "migration_name" FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL`
      )
      .all();
    const appliedNames = new Set(appliedRows.map((row) => row.migration_name));

    const insertMigration = db.prepare(
      `INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "logs", "rolled_back_at", "started_at", "applied_steps_count")
       VALUES (?, ?, ?, ?, NULL, NULL, ?, 1)`
    );

    const appliedMigrations = [];

    for (const migrationName of migrationDirs) {
      if (appliedNames.has(migrationName)) {
        continue;
      }

      const sqlPath = path.join(migrationsDir, migrationName, "migration.sql");
      const sql = fs.readFileSync(sqlPath, "utf-8");
      const checksum = crypto.createHash("sha256").update(sql).digest("hex");
      const startedAt = new Date().toISOString();

      // Disable foreign keys outside the transaction so table-redefine migrations
      // (DROP TABLE / ALTER TABLE RENAME) execute cleanly in SQLite.
      db.exec("PRAGMA foreign_keys = OFF;");
      db.exec("BEGIN;");
      try {
        db.exec(sql);
        const finishedAt = new Date().toISOString();
        insertMigration.run(
          crypto.randomUUID(),
          checksum,
          finishedAt,
          migrationName,
          startedAt
        );
        db.exec("COMMIT;");
        appliedMigrations.push(migrationName);
      } catch (err) {
        try {
          db.exec("ROLLBACK;");
        } catch {
          // Ignore rollback error if transaction is already closed
        }
        throw new Error(
          `Failed to apply migration "${migrationName}": ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        db.exec("PRAGMA foreign_keys = ON;");
      }
    }

    const userCountRow = db.prepare(`SELECT COUNT(*) AS count FROM "User"`).get();
    let seeded = false;

    if (userCountRow && Number(userCountRow.count) === 0) {
      db.exec("BEGIN;");
      try {
        seedDefaultData(db);
        db.exec("COMMIT;");
        seeded = true;
      } catch (err) {
        try {
          db.exec("ROLLBACK;");
        } catch {
          // Ignore rollback error if transaction is already closed
        }
        throw new Error(
          `Failed to seed initial database data: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    return { appliedMigrations, seeded };
  } finally {
    db.close();
  }
}

module.exports = {
  hashPin,
  ensureSessionSecret,
  bootstrapDatabase,
};
