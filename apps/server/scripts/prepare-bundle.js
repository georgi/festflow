#!/usr/bin/env node
/**
 * Prepares the standalone server bundle (apps/server/bundle) for Electron packaging:
 * - Copies compiled dist/, prisma/ (excluding local SQLite db files), and prisma.config.ts
 * - Generates a production package.json with runtime dependencies (pinned to workspace-installed versions when available)
 * - Installs production node_modules (non-symlinked) and runs `prisma generate` using the workspace Prisma CLI
 */

import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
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
const serverRequire = createRequire(pkgPath);

function resolveInstalledVersion(name, fallbackRange) {
  try {
    const depPkgPath = serverRequire.resolve(`${name}/package.json`);
    const depPkg = JSON.parse(fs.readFileSync(depPkgPath, 'utf-8'));
    if (depPkg.version) {
      return depPkg.version;
    }
  } catch {
    // Fall back to declared semver range if not installed in workspace
  }
  return fallbackRange;
}

function resolveDependency(name) {
  const version = pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
  if (!version) {
    throw new Error(
      `Required runtime dependency "${name}" not found in dependencies or devDependencies of ${pkgPath}`
    );
  }
  return resolveInstalledVersion(name, version);
}

function resolvePrismaCliPath(targetPkgPath) {
  const targetRequire = createRequire(targetPkgPath);
  const prismaPkgPath = targetRequire.resolve('prisma/package.json');
  const prismaPkg = JSON.parse(fs.readFileSync(prismaPkgPath, 'utf-8'));
  const binRel =
    typeof prismaPkg.bin === 'string'
      ? prismaPkg.bin
      : prismaPkg.bin?.prisma;
  if (!binRel) {
    throw new Error(`Unable to locate prisma CLI binary in ${prismaPkgPath}`);
  }
  const cliPath = path.resolve(path.dirname(prismaPkgPath), binRel);
  if (!fs.existsSync(cliPath)) {
    throw new Error(`Prisma CLI entrypoint not found at ${cliPath}`);
  }
  return cliPath;
}

const pinnedDeps = {};
for (const [depName, depRange] of Object.entries(pkg.dependencies ?? {})) {
  pinnedDeps[depName] = resolveInstalledVersion(depName, depRange);
}
pinnedDeps['@prisma/client'] = resolveDependency('@prisma/client');

const prodPkg = {
  name: pkg.name,
  private: true,
  type: pkg.type,
  dependencies: pinnedDeps,
  // Installed only to run `prisma generate` into bundle/node_modules/.prisma/client,
  // then pruned with `npm prune --omit=dev` so the desktop app doesn't ship ~100MB of CLI/engines.
  devDependencies: {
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
  // Strip pnpm lifecycle/exec env vars so npm install runs cleanly when invoked via pnpm scripts.
  // Preserves Windows system vars (ComSpec, SystemRoot, Path/PATH, USERPROFILE, etc.).
  const bundleEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(npm_execpath|npm_lifecycle_|npm_package_|npm_node_execpath|npm_command|npm_config_verify_deps_before_run|npm_config_npm_globalconfig|npm_config_user_agent|npm_config_recursive|INIT_CWD)/i.test(
          key
        )
    )
  );
  bundleEnv.DATABASE_URL = process.env.DATABASE_URL || 'file:./prisma/dev.db';

  console.log('Installing server bundle dependencies...');
  // Use shell via execSync so npm.cmd resolves cleanly on Windows (avoids Node 20.12+ EINVAL on .cmd)
  execSync('npm install --no-audit --no-fund', {
    cwd: bundleDir,
    stdio: 'inherit',
    env: bundleEnv,
  });

  const prismaCliPath = resolvePrismaCliPath(outputPkgPath);
  console.log('Generating Prisma client for server bundle...');
  // Invoke the bundle's Prisma CLI directly via node to avoid npx/PATH/shell quoting quirks on Windows.
  execFileSync(process.execPath, [prismaCliPath, 'generate'], {
    cwd: bundleDir,
    stdio: 'inherit',
    env: bundleEnv,
  });

  console.log('Removing build-only Prisma CLI from server bundle...');
  execSync('npm uninstall prisma --ignore-scripts --no-audit --no-fund', {
    cwd: bundleDir,
    stdio: 'inherit',
    env: bundleEnv,
  });

  const generatedClientEntry = path.join(
    bundleDir,
    'node_modules',
    '.prisma',
    'client',
    'index.js'
  );
  if (!fs.existsSync(generatedClientEntry)) {
    throw new Error(
      `Prisma client generation did not produce expected file: ${generatedClientEntry}`
    );
  }
}
