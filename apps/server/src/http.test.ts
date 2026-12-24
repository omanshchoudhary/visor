import { describe, expect, it } from "vitest";

import { visitorNetwork } from "./http.ts";

describe("visitorNetwork", () => {
    it("keeps an ipv4 address as it is", () => {
        expect(visitorNetwork("203.0.113.7")).toBe("203.0.113.7");
    });

    it("treats an ipv4-mapped address as ipv4, however it is written", () => {
        expect(visitorNetwork("::ffff:203.0.113.7")).toBe("203.0.113.7");
        expect(visitorNetwork("::FFFF:cb00:7107")).toBe("203.0.113.7");
        expect(visitorNetwork("0:0:0:0:0:ffff:203.0.113.7")).toBe("203.0.113.7");
    });

    it("gives every address in one /64 the same key", () => {
        const key = visitorNetwork("2001:db8:1:2::1");

        expect(key).toBe("2001:db8:1:2::/64");
        expect(visitorNetwork("2001:DB8:1:2:ffff:ffff:ffff:ffff")).toBe(key);
        expect(visitorNetwork("2001:0db8:0001:0002:0:0:0:9")).toBe(key);
        expect(visitorNetwork("2001:db8:1:3::1")).not.toBe(key);
    });

    it("fills in the zeros a short address leaves out", () => {
        expect(visitorNetwork("::1")).toBe("0:0:0:0::/64");
        expect(visitorNetwork("2001:db8::5")).toBe("2001:db8:0:0::/64");
        expect(visitorNetwork("2001:db8:0:0:1::5")).toBe("2001:db8:0:0::/64");
        expect(visitorNetwork("2001:db8::1:2:3:4:5")).toBe("2001:db8:0:1::/64");
        expect(visitorNetwork("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    });

    it("puts everything that isn't an address under one key", () => {
        expect(visitorNetwork(undefined)).toBe("unknown");
        expect(visitorNetwork("")).toBe("unknown");
        expect(visitorNetwork("203.0.113.7:5050")).toBe("unknown");
        expect(visitorNetwork("x".repeat(9000))).toBe("unknown");
    });
});
