#!/usr/bin/env node
/**
 * Prepares the standalone server bundle (apps/server/bundle) for Electron packaging:
 * - Copies compiled dist/, prisma/ (excluding local SQLite db files), and prisma.config.ts
 * - Generates a production package.json with runtime dependencies (including @prisma/client and prisma)
 * - Installs production node_modules (non-symlinked) and runs `prisma generate`
 */

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverDir = path.resolve(__dirname, '..');
const bundleDir = path.join(serverDir, 'bundle');
const distDir = path.join(serverDir, 'dist');
const prismaDir = path.join(serverDir, 'prisma');
const prismaConfigPath = path.join(serverDir, 'prisma.config.ts');
const pkgPath = path.join(serverDir, 'package.json');

const skipInstall = process.argv.includes('--skip-install');

if (!fs.existsSync(distDir)) {
  console.error(
    `Missing server build output at ${distDir}. Run "pnpm -C apps/server build" first.`
  );
  process.exit(1);
}

if (!fs.existsSync(prismaDir)) {
  console.error(`Missing Prisma directory at ${prismaDir}.`);
  process.exit(1);
}

if (!fs.existsSync(prismaConfigPath)) {
  console.error(`Missing Prisma config at ${prismaConfigPath}.`);
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));

function resolveDependency(name) {
  const version = pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
  if (!version) {
    throw new Error(
      `Required runtime dependency "${name}" not found in dependencies or devDependencies of ${pkgPath}`
    );
  }
  return version;
}

const prodPkg = {
  name: pkg.name,
  private: true,
  type: pkg.type,
  dependencies: {
    ...(pkg.dependencies ?? {}),
    '@prisma/client': resolveDependency('@prisma/client'),
    prisma: resolveDependency('prisma'),
  },
};

// Clean and recreate bundle directory
fs.rmSync(bundleDir, { recursive: true, force: true });
fs.mkdirSync(bundleDir, { recursive: true });

// Copy compiled server, Prisma schema/migrations (excluding local SQLite files), and prisma.config.ts
fs.cpSync(distDir, path.join(bundleDir, 'dist'), { recursive: true });
fs.cpSync(prismaDir, path.join(bundleDir, 'prisma'), {
  recursive: true,
  filter: (src) => {
    const base = path.basename(src);
    return !/\.(db|sqlite)(-journal|-wal|-shm)?$/i.test(base);
  },
});
fs.copyFileSync(prismaConfigPath, path.join(bundleDir, 'prisma.config.ts'));

// Write production package.json
const outputPkgPath = path.join(bundleDir, 'package.json');
fs.writeFileSync(outputPkgPath, `${JSON.stringify(prodPkg, null, 2)}\n`);
console.log('Prepared server bundle files at:', bundleDir);

if (!skipInstall) {
  // Strip pnpm lifecycle/exec env vars so npm install runs cleanly when invoked via pnpm scripts
  const bundleEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(npm_execpath|npm_lifecycle_|npm_package_|npm_node_execpath|npm_command|npm_config_verify_deps_before_run|npm_config_npm_globalconfig)/i.test(
          key
        )
    )
  );
  bundleEnv.DATABASE_URL = process.env.DATABASE_URL || 'file:./prisma/dev.db';

  console.log('Installing production server dependencies...');
  execSync('npm install --omit=dev', {
    cwd: bundleDir,
    stdio: 'inherit',
    env: bundleEnv,
  });

  console.log('Generating Prisma client for server bundle...');
  execSync('npx prisma generate', {
    cwd: bundleDir,
    stdio: 'inherit',
    env: bundleEnv,
  });
}
