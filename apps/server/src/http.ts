import { createHash, timingSafeEqual } from "node:crypto";
import { isIPv4, isIPv6, SocketAddress } from "node:net";

import type { Request } from "express";

import { config } from "./config.ts";

export function bearerToken(authorization: string | undefined): string | undefined {
    const [scheme, token] = authorization?.split(" ") ?? [];

    if (scheme?.toLowerCase() !== "bearer" || !token) {
        return undefined;
    }

    return token;
}

function sameSecret(sent: string, expected: string): boolean {
    const [a, b] = [sent, expected].map((value) => createHash("sha256").update(value).digest());
    return a !== undefined && b !== undefined && timingSafeEqual(a, b);
}

// only a proxy that knows the secret may say who the visitor is
export function visitorAddress(req: Request): string | undefined {
    const sent = req.get("x-visor-proxy-secret");

    if (config.PROXY_SECRET && sent && sameSecret(sent, config.PROXY_SECRET)) {
        return req.get("x-forwarded-for")?.split(",")[0]?.trim() ?? req.ip;
    }

    return req.ip;
}

// one person usually has a whole ipv6 /64
export function visitorNetwork(address = ""): string {
    if (isIPv4(address)) {
        return address;
    }
    if (!isIPv6(address)) {
        return "unknown";
    }

    const full = new SocketAddress({ address, family: "ipv6" }).address;
    if (full.startsWith("::ffff:") && full.includes(".")) {
        return full.slice("::ffff:".length);
    }

    const [start = "", end] = full.split("::");
    const groups = start.split(":").filter(Boolean);
    const last = end?.split(":").filter(Boolean) ?? [];
    const zeros = Array<string>(8 - groups.length - last.length).fill("0");
    return `${[...groups, ...zeros, ...last].slice(0, 4).join(":")}::/64`;
}
