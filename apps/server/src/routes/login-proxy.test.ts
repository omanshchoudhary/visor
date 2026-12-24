import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app.ts";
import { signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

const { SECRET } = vi.hoisted(() => {
    const SECRET = "proxy-secret-that-is-long-enough-to-pass";
    process.env.PROXY_SECRET = SECRET;
    return { SECRET };
});

const OWNER = "198.51.100.1";
const ATTACKER = "203.0.113.7";
const PROXY = "76.76.21.9";
const EMAIL = "owner@example.com";

type Sent = { from: string; secret?: string; password?: string };

function tryLogin({ from, secret, password = "wrong" }: Sent) {
    const call = request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", `${from}, ${PROXY}`)
        .send({ email: EMAIL, password });

    return secret === undefined ? call : call.set("X-Visor-Proxy-Secret", secret);
}

async function guess(sent: Sent, times: number): Promise<number[]> {
    const statuses = [];
    for (let attempt = 0; attempt < times; attempt += 1) {
        statuses.push((await tryLogin(sent)).status);
    }
    return statuses;
}

describe("login limit behind a proxy that knows the secret", () => {
    beforeEach(async () => {
        await resetDatabase();
        await signUp(EMAIL);
    });

    it("lets the owner in while someone else is blocked for guessing", async () => {
        const statuses = await guess({ from: ATTACKER, secret: SECRET }, 12);

        expect(statuses.filter((status) => status === 401)).toHaveLength(10);
        expect(statuses.at(-1)).toBe(429);

        const owner = await tryLogin({ from: OWNER, secret: SECRET, password: "password1" });
        expect(owner.status).toBe(200);
    });

    it("doesn't believe an address without the right secret", async () => {
        const wrong = [undefined, "", "$PROXY_SECRET", `${SECRET}x`, SECRET.toUpperCase()];
        const statuses = [];
        for (let attempt = 0; attempt < 12; attempt += 1) {
            const secret = wrong[attempt % wrong.length];
            statuses.push((await tryLogin({ from: `192.0.2.${attempt}`, secret })).status);
        }

        expect(statuses.filter((status) => status === 401)).toHaveLength(10);
        expect(statuses.at(-1)).toBe(429);
    });

    it("keeps guessing past the proxy from locking the owner out", async () => {
        await guess({ from: OWNER }, 12);

        const owner = await tryLogin({ from: OWNER, secret: SECRET, password: "password1" });
        expect(owner.status).toBe(200);
    });
});
