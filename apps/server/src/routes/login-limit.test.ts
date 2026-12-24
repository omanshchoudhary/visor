import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app.ts";
import { accountLoginRateLimiter } from "../services/rate-limit.ts";
import { signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

vi.hoisted(() => {
    process.env.TRUST_PROXY_HOPS = "1";
});

const OWNER = "198.51.100.1";
const ATTACKER = "203.0.113.7";

const tryLogin = (from: string, email: string, password: string) =>
    request(app).post("/api/auth/login").set("X-Forwarded-For", from).send({ email, password });

async function guess(from: string, email: string, times: number): Promise<number[]> {
    const statuses = [];
    for (let attempt = 0; attempt < times; attempt += 1) {
        statuses.push((await tryLogin(from, email, "wrong")).status);
    }
    return statuses;
}

describe("login limit behind one proxy", () => {
    beforeEach(async () => {
        await resetDatabase();
        await signUp("owner@example.com");
        vi.useFakeTimers({ toFake: ["Date"] });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("lets the owner in while someone else is blocked for guessing", async () => {
        const statuses = await guess(ATTACKER, "owner@example.com", 40);

        expect(statuses.filter((status) => status === 401)).toHaveLength(10);
        expect(statuses.at(-1)).toBe(429);
        expect((await tryLogin(OWNER, "owner@example.com", "password1")).status).toBe(200);
        expect((await tryLogin(ATTACKER, "owner@example.com", "password1")).status).toBe(429);
    });

    it("doesn't let one address use up the limit for all addresses", async () => {
        await guess(ATTACKER, "owner@example.com", 150);

        expect((await tryLogin(OWNER, "owner@example.com", "password1")).status).toBe(200);
    });

    it("stops guessing from many addresses after 100 tries, then allows one every 6 seconds", async () => {
        const statuses = [];
        for (let host = 1; host <= 10; host += 1) {
            statuses.push(...(await guess(`192.0.2.${host}`, "owner@example.com", 10)));
        }
        expect(statuses).toEqual(statuses.map(() => 401));

        const blocked = await tryLogin(ATTACKER, "owner@example.com", "wrong");
        expect(blocked.status).toBe(429);
        expect(blocked.headers["retry-after"]).toBe("6");

        vi.setSystemTime(Date.now() + 6000);
        expect(await guess(ATTACKER, "owner@example.com", 2)).toEqual([401, 429]);
    }, 30_000);

    it("doesn't count successful logins towards the limit for all addresses", async () => {
        accountLoginRateLimiter.consume("owner@example.com", 99);

        for (let round = 0; round < 3; round += 1) {
            const answer = await tryLogin(OWNER, "owner@example.com", "password1");
            expect(answer.status).toBe(200);
        }

        expect(await guess(ATTACKER, "owner@example.com", 2)).toEqual([401, 429]);
    });

    it("clears only the address that logged in", async () => {
        await guess(ATTACKER, "owner@example.com", 10);
        await guess(OWNER, "owner@example.com", 9);

        expect((await tryLogin(OWNER, "owner@example.com", "password1")).status).toBe(200);

        expect(await guess(ATTACKER, "owner@example.com", 1)).toEqual([429]);
        const again = await guess(OWNER, "owner@example.com", 11);
        expect(again.filter((status) => status === 401)).toHaveLength(10);
    });

    it("ignores the part of the header the visitor wrote", async () => {
        const statuses = [];
        for (let attempt = 0; attempt < 11; attempt += 1) {
            statuses.push(
                (await tryLogin(`192.0.2.${attempt}, ${ATTACKER}`, "owner@example.com", "wrong"))
                    .status,
            );
        }

        expect(statuses.filter((status) => status === 401)).toHaveLength(10);
        expect(statuses.at(-1)).toBe(429);
    });

    it("counts a whole ipv6 /64 as one visitor", async () => {
        const statuses = [];
        for (let attempt = 0; attempt < 11; attempt += 1) {
            const from = `2001:db8:1:2::${attempt + 1}`;
            statuses.push((await tryLogin(from, "owner@example.com", "wrong")).status);
        }

        expect(statuses.at(-1)).toBe(429);
        expect(await guess("2001:db8:1:3::1", "owner@example.com", 1)).toEqual([401]);
    });

    it("answers the same for an account that doesn't exist", async () => {
        const answer = async (from: string, email: string) => {
            const { status, text, headers } = await tryLogin(from, email, "wrong");
            const names = Object.keys(headers).sort();
            return { status, text, names, retryAfter: String(headers["retry-after"]) };
        };
        const answers = async (email: string) => {
            const seen = [];
            for (let attempt = 0; attempt < 12; attempt += 1) {
                seen.push(await answer(ATTACKER, email));
            }
            accountLoginRateLimiter.consume(email, 89);
            seen.push(await answer(OWNER, email), await answer(OWNER, email));
            return seen;
        };

        const known = await answers("owner@example.com");
        const unknown = await answers("ghost@example.com");

        expect(unknown).toEqual(known);
        expect(known.slice(9).map((seen) => seen.retryAfter)).toEqual([
            "undefined",
            "60",
            "60",
            "undefined",
            "6",
        ]);
    });
});
