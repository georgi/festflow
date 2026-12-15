const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");

const ARCH_ENUM_TO_NAME = {
  0: "ia32",
  1: "x64",
  2: "armv7l",
  3: "arm64",
  4: "universal",
};

const MACHO_CPUTYPE_BY_ARCH = {
  x64: 0x01000007, // CPU_TYPE_X86_64
  arm64: 0x0100000c, // CPU_TYPE_ARM64
};

const PE_MACHINE_BY_ARCH = {
  ia32: 0x014c, // IMAGE_FILE_MACHINE_I386
  x64: 0x8664, // IMAGE_FILE_MACHINE_AMD64
  arm64: 0xaa64, // IMAGE_FILE_MACHINE_ARM64
};

const ELF_MACHINE_BY_ARCH = {
  x64: 0x3e, // EM_X86_64
  arm64: 0xb7, // EM_AARCH64
};

function resolveArchName(arch) {
  if (typeof arch === "string" && arch.length > 0) {
    return arch;
  }
  const mapped = ARCH_ENUM_TO_NAME[arch];
  if (!mapped) {
    throw new Error(`[afterPack] Unsupported electron-builder arch value: ${String(arch)}`);
  }
  return mapped;
}

function resolveElectronVersion(context) {
  const frameworkVersion = context.packager?.info?.framework?.version;
  if (typeof frameworkVersion === "string" && frameworkVersion.length > 0) {
    return frameworkVersion;
  }
  const electronPkgPath = path.resolve(__dirname, "..", "node_modules", "electron", "package.json");
  const electronPkg = JSON.parse(fs.readFileSync(electronPkgPath, "utf-8"));
  if (!electronPkg.version) {
    throw new Error(`[afterPack] Unable to determine Electron version from ${electronPkgPath}`);
  }
  return electronPkg.version;
}

function resolveMacAppPath(context) {
  const productFilename = context.packager?.appInfo?.productFilename || "FestFlow";
  return path.join(context.appOutDir, `${productFilename}.app`);
}

function resolveResourcesDir(context) {
  if (context.electronPlatformName === "darwin") {
    return path.join(resolveMacAppPath(context), "Contents", "Resources");
  }
  return path.join(context.appOutDir, "resources");
}

function verifyBinaryFormatAndArch(binaryPath, platform, arch) {
  if (!fs.existsSync(binaryPath)) {
    throw new Error(`[afterPack] Expected native addon not found: ${binaryPath}`);
  }

  const stat = fs.statSync(binaryPath);
  if (stat.size < 64) {
    throw new Error(`[afterPack] Native addon appears truncated (${stat.size} bytes): ${binaryPath}`);
  }

  const fd = fs.openSync(binaryPath, "r");
  const header = Buffer.alloc(Math.min(stat.size, 4096));
  try {
    fs.readSync(fd, header, 0, header.length, 0);
  } finally {
    fs.closeSync(fd);
  }

  if (platform === "darwin") {
    const expectedCpu = MACHO_CPUTYPE_BY_ARCH[arch];
    if (!expectedCpu) {
      throw new Error(`[afterPack] Unsupported macOS arch for verification: ${arch}`);
    }
    const magicLE = header.readUInt32LE(0);
    const magicBE = header.readUInt32BE(0);
    if (magicLE === 0xfeedfacf) {
      const cpuType = header.readUInt32LE(4);
      if (cpuType !== expectedCpu) {
        throw new Error(
          `[afterPack] Mach-O arch mismatch in ${binaryPath}: expected ${arch} (0x${expectedCpu.toString(16)}), got 0x${cpuType.toString(16)}`
        );
      }
      return `Mach-O 64-bit (${arch}, ${stat.size} bytes)`;
    }
    if (magicBE === 0xcafebabe) {
      const nfatArch = header.readUInt32BE(4);
      const sliceCpus = [];
      for (let i = 0; i < nfatArch; i += 1) {
        const offset = 8 + i * 20;
        if (offset + 4 <= header.length) {
          sliceCpus.push(header.readUInt32BE(offset));
        }
      }
      if (!sliceCpus.includes(expectedCpu)) {
        throw new Error(
          `[afterPack] Universal Mach-O in ${binaryPath} does not include ${arch} slice (found: ${sliceCpus.map((c) => `0x${c.toString(16)}`).join(", ")})`
        );
      }
      return `Mach-O universal (${arch} slice verified, ${stat.size} bytes)`;
    }
    throw new Error(
      `[afterPack] ${binaryPath} is not a valid Mach-O binary (magic=0x${magicLE.toString(16)})`
    );
  }

  if (platform === "win32") {
    const expectedMachine = PE_MACHINE_BY_ARCH[arch];
    if (!expectedMachine) {
      throw new Error(`[afterPack] Unsupported Windows arch for verification: ${arch}`);
    }
    if (header.readUInt16LE(0) !== 0x5a4d) {
      throw new Error(`[afterPack] ${binaryPath} is not a valid PE binary (missing MZ header)`);
    }
    const peOffset = header.readUInt32LE(0x3c);
    if (peOffset + 6 > header.length) {
      throw new Error(`[afterPack] Invalid PE header offset (0x${peOffset.toString(16)}) in ${binaryPath}`);
    }
    const peSig = header.toString("ascii", peOffset, peOffset + 4);
    if (peSig !== "PE\0\0") {
      throw new Error(`[afterPack] Missing PE signature in ${binaryPath}`);
    }
    const machine = header.readUInt16LE(peOffset + 4);
    if (machine !== expectedMachine) {
      throw new Error(
        `[afterPack] PE machine mismatch in ${binaryPath}: expected ${arch} (0x${expectedMachine.toString(16)}), got 0x${machine.toString(16)}`
      );
    }
    return `PE32+ (${arch}, ${stat.size} bytes)`;
  }

  if (platform === "linux") {
    const expectedMachine = ELF_MACHINE_BY_ARCH[arch];
    if (!expectedMachine) {
      throw new Error(`[afterPack] Unsupported Linux arch for verification: ${arch}`);
    }
    if (header.subarray(0, 4).toString("binary") !== "\x7fELF") {
      throw new Error(`[afterPack] ${binaryPath} is not a valid ELF binary`);
    }
    const machine = header.readUInt16LE(18);
    if (machine !== expectedMachine) {
      throw new Error(
        `[afterPack] ELF machine mismatch in ${binaryPath}: expected ${arch} (0x${expectedMachine.toString(16)}), got 0x${machine.toString(16)}`
      );
    }
    return `ELF (${arch}, ${stat.size} bytes)`;
  }

  return `binary (${stat.size} bytes)`;
}

function buildCleanPrebuildEnv() {
  const cleanEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      /^npm_config_(target|runtime|arch|platform|build_from_source|libc|debug|download|tag_prefix|local_prebuilds)$/i.test(
        key
      )
    ) {
      continue;
    }
    cleanEnv[key] = value;
  }
  return cleanEnv;
}

function assertExists(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`[afterPack] Missing required packaged ${label}: ${filePath}`);
  }
}

module.exports = async function afterPack(context) {
  const platform = context.electronPlatformName;
  const arch = resolveArchName(context.arch);
  const electronVersion = resolveElectronVersion(context);
  const resourcesDir = resolveResourcesDir(context);

  const serverDir = path.join(resourcesDir, "app", "server");
  const webDistDir = path.join(resourcesDir, "app", "web", "dist");
  const betterSqliteDir = path.join(serverDir, "node_modules", "better-sqlite3");
  const betterSqlitePkgPath = path.join(betterSqliteDir, "package.json");

  // Verify critical extraResources were packaged cleanly
  assertExists(path.join(webDistDir, "index.html"), "web frontend dist/index.html");
  assertExists(path.join(serverDir, "dist", "index.js"), "server dist/index.js");
  assertExists(path.join(serverDir, "prisma", "migrations"), "Prisma migrations directory");
  assertExists(
    path.join(serverDir, "node_modules", ".prisma", "client", "index.js"),
    "generated Prisma client"
  );
  assertExists(betterSqlitePkgPath, "better-sqlite3 package.json");

  // Remove any previously compiled/downloaded Node-ABI or wrong-arch native binary
  fs.rmSync(path.join(betterSqliteDir, "build"), { recursive: true, force: true });

  const betterSqliteRequire = createRequire(betterSqlitePkgPath);
  const prebuildInstallPkgPath = betterSqliteRequire.resolve("prebuild-install/package.json");
  const prebuildInstallDir = path.dirname(prebuildInstallPkgPath);
  const prebuildInstallBin = path.join(prebuildInstallDir, "bin.js");

  const prebuildInstallRequire = createRequire(prebuildInstallPkgPath);
  const nodeAbi = prebuildInstallRequire("node-abi");
  const expectedAbi = nodeAbi.getAbi(electronVersion, "electron");

  console.log(
    `[afterPack] Installing better-sqlite3 prebuild for electron@${electronVersion} (ABI ${expectedAbi}) target=${platform}-${arch}`
  );

  const args = [
    prebuildInstallBin,
    "--runtime=electron",
    `--target=${electronVersion}`,
    `--platform=${platform}`,
    `--arch=${arch}`,
    "--force",
    "--verbose",
  ];

  const cleanEnv = buildCleanPrebuildEnv();
  const maxAttempts = 3;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      execFileSync(process.execPath, args, {
        cwd: betterSqliteDir,
        stdio: "inherit",
        env: cleanEnv,
      });
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        console.warn(
          `[afterPack] prebuild-install attempt ${attempt}/${maxAttempts} failed; retrying in 2s...`
        );
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  }

  if (lastError) {
    throw new Error(
      `[afterPack] Failed to install better-sqlite3 Electron prebuild for electron@${electronVersion} (ABI ${expectedAbi}, ${platform}-${arch}): ${lastError.message}`
    );
  }

  const addonPath = path.join(betterSqliteDir, "build", "Release", "better_sqlite3.node");
  const summary = verifyBinaryFormatAndArch(addonPath, platform, arch);
  console.log(`[afterPack] Verified ${addonPath}: ${summary}`);

  const isUnsignedMacBuild =
    platform === "darwin" &&
    !process.env.CSC_LINK &&
    process.env.CSC_IDENTITY_AUTO_DISCOVERY === "false";

  if (isUnsignedMacBuild && process.platform === "darwin") {
    const appPath = resolveMacAppPath(context);
    console.log(`[afterPack] Ad-hoc signing macOS bundle: ${appPath}`);
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", appPath], {
      stdio: "inherit",
    });
    console.log(`[afterPack] Verifying macOS bundle signature: ${appPath}`);
    execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], {
      stdio: "inherit",
    });
    console.log(`[afterPack] Verified ad-hoc signature for ${appPath}`);
  }
};
