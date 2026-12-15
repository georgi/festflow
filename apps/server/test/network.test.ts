import assert from "node:assert/strict";
import os from "node:os";
import { describe, it } from "node:test";
import { getNetworkInfo } from "../src/lib/network";

function ipv4(
  address: string,
  overrides: Partial<os.NetworkInterfaceInfoIPv4> = {}
): os.NetworkInterfaceInfo {
  return {
    address,
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:11:22:33:44:55",
    internal: false,
    cidr: `${address}/24`,
    ...overrides
  };
}

function ipv6(
  address: string,
  overrides: Partial<os.NetworkInterfaceInfoIPv6> = {}
): os.NetworkInterfaceInfo {
  return {
    address,
    netmask: "ffff:ffff:ffff:ffff::",
    family: "IPv6",
    mac: "00:11:22:33:44:55",
    internal: false,
    cidr: `${address}/64`,
    scopeid: 0,
    ...overrides
  };
}

describe("getNetworkInfo", () => {
  it("prioritizes physical Wi-Fi RFC1918 over Docker, utun, VPN, and Windows virtual interfaces", () => {
    const info = getNetworkInfo(3000, {
      docker0: [ipv4("172.17.0.1")],
      utun3: [ipv4("10.8.0.2")],
      tailscale0: [ipv4("100.64.12.34")],
      wg0: [ipv4("10.200.0.1")],
      awdl0: [ipv4("192.168.99.2")],
      "vEthernet (WSL)": [ipv4("172.25.16.1")],
      "VMware Network Adapter VMnet8": [ipv4("192.168.128.1")],
      en1: [ipv4("192.168.1.50")],
      en0: [ipv4("192.168.1.42")]
    });

    assert.equal(info.port, 3000);
    assert.equal(info.hostname, os.hostname());
    assert.equal(info.primaryUrl, "http://192.168.1.42:3000");
    assert.equal(info.primaryLoginUrl, "http://192.168.1.42:3000/login");

    assert.equal(info.urls[0]?.interfaceName, "en0");
    assert.equal(info.urls[0]?.address, "192.168.1.42");
    assert.equal(info.urls[0]?.isPreferred, true);

    assert.equal(info.urls[1]?.interfaceName, "en1");
    assert.equal(info.urls[1]?.isPreferred, false);

    // Every physical interface should rank ahead of every virtual/VPN interface
    const virtualNames = new Set([
      "docker0",
      "utun3",
      "tailscale0",
      "wg0",
      "awdl0",
      "vEthernet (WSL)",
      "VMware Network Adapter VMnet8"
    ]);
    for (const entry of info.urls.slice(2)) {
      assert.ok(virtualNames.has(entry.interfaceName), `Expected virtual interface, got ${entry.interfaceName}`);
      assert.equal(entry.isPreferred, false);
    }
  });

  it("prioritizes Windows Wi-Fi over Hyper-V/WSL/VirtualBox virtual adapters", () => {
    const info = getNetworkInfo(3000, {
      "vEthernet (Default Switch)": [ipv4("172.20.10.1")],
      "VirtualBox Host-Only Network": [ipv4("192.168.56.1")],
      "NordLynx": [ipv4("10.5.0.2")],
      "Wi-Fi": [ipv4("10.0.1.25")],
      Ethernet: [ipv4("192.168.2.15")]
    });

    assert.equal(info.urls[0]?.interfaceName, "Wi-Fi");
    assert.equal(info.urls[0]?.isPreferred, true);
    assert.equal(info.urls[1]?.interfaceName, "Ethernet");
    assert.equal(info.urls[1]?.isPreferred, false);
  });

  it("excludes internal, IPv6, loopback, link-local (169.254.x.x), and 0.0.0.0 addresses", () => {
    const legacyNumericIpv4 = {
      ...ipv4("192.168.10.7"),
      family: 4
    } as unknown as os.NetworkInterfaceInfo;

    const info = getNetworkInfo(3000, {
      lo0: [ipv4("127.0.0.1", { internal: true }), ipv6("::1", { internal: true })],
      fakeLoopback: [ipv4("127.0.1.1", { internal: false })],
      linkLocal: [ipv4("169.254.12.34")],
      unspecified: [ipv4("0.0.0.0")],
      ipv6Only: [ipv6("fe80::1"), ipv6("2001:db8::1")],
      wlan0: [legacyNumericIpv4]
    });

    assert.equal(info.urls.length, 1);
    assert.deepEqual(info.urls[0], {
      address: "192.168.10.7",
      interfaceName: "wlan0",
      url: "http://192.168.10.7:3000",
      loginUrl: "http://192.168.10.7:3000/login",
      isPreferred: true
    });
  });

  it("deduplicates identical IP addresses and keeps the highest-ranked interface", () => {
    const info = getNetworkInfo(3000, {
      bridge0: [ipv4("192.168.1.42")],
      en0: [ipv4("192.168.1.42"), ipv4("192.168.1.42")]
    });

    assert.equal(info.urls.length, 1);
    assert.equal(info.urls[0]?.interfaceName, "en0");
    assert.equal(info.urls[0]?.address, "192.168.1.42");
    assert.equal(info.urls[0]?.isPreferred, true);
  });

  it("omits :80 only when port is 80 and includes :port otherwise", () => {
    const onPort80 = getNetworkInfo(80, { en0: [ipv4("192.168.1.42")] });
    assert.equal(onPort80.port, 80);
    assert.equal(onPort80.primaryUrl, "http://192.168.1.42");
    assert.equal(onPort80.primaryLoginUrl, "http://192.168.1.42/login");
    assert.equal(onPort80.urls[0]?.url, "http://192.168.1.42");
    assert.equal(onPort80.urls[0]?.loginUrl, "http://192.168.1.42/login");

    const onPort443 = getNetworkInfo(443, { en0: [ipv4("192.168.1.42")] });
    assert.equal(onPort443.primaryUrl, "http://192.168.1.42:443");
    assert.equal(onPort443.primaryLoginUrl, "http://192.168.1.42:443/login");

    const onEphemeral = getNetworkInfo(54321, { en0: [ipv4("192.168.1.42")] });
    assert.equal(onEphemeral.primaryUrl, "http://192.168.1.42:54321");
    assert.equal(onEphemeral.primaryLoginUrl, "http://192.168.1.42:54321/login");
  });

  it("returns empty urls and null primary links when completely offline", () => {
    const info = getNetworkInfo(3000, {
      lo0: [ipv4("127.0.0.1", { internal: true })],
      en0: [ipv4("169.254.1.2")]
    });

    assert.equal(info.port, 3000);
    assert.equal(info.hostname, os.hostname());
    assert.equal(info.primaryUrl, null);
    assert.equal(info.primaryLoginUrl, null);
    assert.deepEqual(info.urls, []);
  });
});
