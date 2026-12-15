import os from "node:os";

export type NetworkAddress = {
  address: string;
  interfaceName: string;
  url: string;
  loginUrl: string;
  isPreferred: boolean;
};

export type NetworkInfo = {
  port: number;
  hostname: string;
  primaryUrl: string | null;
  primaryLoginUrl: string | null;
  urls: NetworkAddress[];
};

const VIRTUAL_INTERFACE_PREFIX =
  /^(utun|awdl|llw|bridge|docker|br-|veth|vmnet|vboxnet|virbr|tailscale|wg|tun|tap|zt|anpi|ap\d)/i;

const VIRTUAL_INTERFACE_WINDOWS =
  /vEthernet|Hyper-V|WSL|VirtualBox|VMware|Loopback|Tailscale|ZeroTier|NordLynx|WireGuard/i;

const PREFERRED_WIFI_NAME = /^(en0|wlan\d*|wlp\w*|wi-?fi(\s+\d+)?)$/i;
const PREFERRED_LAN_NAME = /^(en1|eth\d*|en[ops]\w*|ethernet(\s+\d+)?)$/i;
const SECONDARY_EN_NAME = /^en\d+$/i;
const GENERIC_LAN_KEYWORD = /wi-?fi|wlan|ethernet/i;

function isIpv4Family(family: string | number): boolean {
  return family === "IPv4" || family === 4;
}

function isExcludedIpv4(address: string): boolean {
  if (!address) return true;
  if (address === "0.0.0.0") return true;
  if (address.startsWith("127.")) return true;
  if (address.startsWith("169.254.")) return true;
  return false;
}

function isVirtualInterface(interfaceName: string): boolean {
  return VIRTUAL_INTERFACE_PREFIX.test(interfaceName) || VIRTUAL_INTERFACE_WINDOWS.test(interfaceName);
}

function rfc1918Score(address: string): number {
  const parts = address.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return 0;
  }
  const a = parts[0];
  const b = parts[1];
  if (a === 192 && b === 168) return 110;
  if (a === 10) return 105;
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return 100;
  return 0;
}

function interfaceNameScore(interfaceName: string): number {
  if (isVirtualInterface(interfaceName)) {
    return -1000;
  }
  if (PREFERRED_WIFI_NAME.test(interfaceName)) {
    return 60;
  }
  if (PREFERRED_LAN_NAME.test(interfaceName)) {
    return 45;
  }
  if (SECONDARY_EN_NAME.test(interfaceName)) {
    return 35;
  }
  if (GENERIC_LAN_KEYWORD.test(interfaceName)) {
    return 30;
  }
  return 0;
}

function scoreCandidate(interfaceName: string, address: string): number {
  return interfaceNameScore(interfaceName) + rfc1918Score(address);
}

function normalizePort(port: number): number {
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 3000;
}

export function getNetworkInfo(
  port: number,
  interfacesOverride?: NodeJS.Dict<os.NetworkInterfaceInfo[]>
): NetworkInfo {
  const normalizedPort = normalizePort(port);
  const portSuffix = normalizedPort === 80 ? "" : `:${normalizedPort}`;
  const interfaces = interfacesOverride ?? os.networkInterfaces();

  const candidates: Array<{
    address: string;
    interfaceName: string;
    score: number;
  }> = [];

  for (const [interfaceName, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (!entry || entry.internal) continue;
      if (!isIpv4Family(entry.family as string | number)) continue;
      const address = entry.address.trim();
      if (isExcludedIpv4(address)) continue;

      candidates.push({
        address,
        interfaceName,
        score: scoreCandidate(interfaceName, address)
      });
    }
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const ifaceCmp = a.interfaceName.localeCompare(b.interfaceName);
    if (ifaceCmp !== 0) return ifaceCmp;
    return a.address.localeCompare(b.address);
  });

  const seenAddresses = new Set<string>();
  const urls: NetworkAddress[] = [];

  for (const candidate of candidates) {
    if (seenAddresses.has(candidate.address)) continue;
    seenAddresses.add(candidate.address);

    const url = `http://${candidate.address}${portSuffix}`;
    urls.push({
      address: candidate.address,
      interfaceName: candidate.interfaceName,
      url,
      loginUrl: `${url}/login`,
      isPreferred: urls.length === 0
    });
  }

  const primary = urls[0] ?? null;

  return {
    port: normalizedPort,
    hostname: os.hostname(),
    primaryUrl: primary ? primary.url : null,
    primaryLoginUrl: primary ? primary.loginUrl : null,
    urls
  };
}
