import os from "node:os";
import type { NextConfig } from "next";

function hostnameFrom(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = trimmed.includes("://") ? new URL(trimmed) : new URL(`http://${trimmed}`);
    return url.hostname.replace(/^\[|\]$/g, "") || null;
  } catch {
    return trimmed.replace(/:\d+$/, "").replace(/^\[|\]$/g, "") || null;
  }
}

function allowedDevOrigins(): string[] {
  const hosts = new Set<string>(["127.0.0.1", "::1", "[::1]"]);

  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (!entry.address) continue;
      const address = entry.address.split("%")[0];
      hosts.add(address);
      if (address.includes(":")) hosts.add(`[${address}]`);
    }
  }

  const extra = [process.env.ALLOWED_DEV_ORIGINS, process.env.DEV_ORIGIN, process.env.PUBLIC_HOST]
    .filter((value): value is string => Boolean(value && value.trim()))
    .join(",");

  for (const part of extra.split(/[,\s]+/)) {
    const host = hostnameFrom(part);
    if (!host) continue;
    hosts.add(host);
    if (host.includes(":")) hosts.add(`[${host}]`);
  }

  return [...hosts];
}

const nextConfig: NextConfig = {
  allowedDevOrigins: allowedDevOrigins(),
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
};

export default nextConfig;
