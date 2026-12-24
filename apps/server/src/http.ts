import { isIPv4, isIPv6, SocketAddress } from "node:net";

export function bearerToken(authorization: string | undefined): string | undefined {
    const [scheme, token] = authorization?.split(" ") ?? [];

    if (scheme?.toLowerCase() !== "bearer" || !token) {
        return undefined;
    }

    return token;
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
