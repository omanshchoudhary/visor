import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import type { Prisma } from "../generated/prisma/client.ts";
import { sendMail } from "../services/mailer.ts";
import { hashToken, randomToken } from "../services/tokens.ts";
import { resetDatabase, untilWaitingForLock } from "../test/database.ts";

vi.mock("../services/mailer.ts", () => ({ sendMail: vi.fn() }));

const sendMailMock = vi.mocked(sendMail);

describe("POST /api/auth/register", () => {
    beforeEach(async () => {
        await resetDatabase();
    });

    it("returns 201 without a password hash", async () => {
        const response = await request(app).post("/api/auth/register").send({
            email: "ada@example.com",
            name: "Ada",
            password: "password1",
        });

        expect(response.status).toBe(201);
        expect(response.body).toEqual({
            id: expect.any(String) as string,
            email: "ada@example.com",
            name: "Ada",
        });
        expect(response.body).not.toHaveProperty("passwordHash");
    });

    it("returns 409 for a duplicate email", async () => {
        const body = {
            email: "ada@example.com",
            name: "Ada",
            password: "password1",
        };

        await request(app).post("/api/auth/register").send(body);
        const response = await request(app).post("/api/auth/register").send(body);

        expect(response.status).toBe(409);
        expect(response.body).toEqual({ error: "Email already taken" });
    });

    it("returns 400 for a bad body", async () => {
        const response = await request(app).post("/api/auth/register").send({
            email: "not-an-email",
            name: "Ada",
            password: "short",
        });

        const body = response.body as { error: string; fields?: unknown };

        expect(response.status).toBe(400);
        expect(body.error).toBe("Invalid request");
        expect(body.fields).toBeDefined();
    });
});

describe("POST /api/auth/login", () => {
    beforeEach(async () => {
        await resetDatabase();
    });

    it("returns 200 with an access token and refresh cookie", async () => {
        const signup = await request(app).post("/api/auth/register").send({
            email: "ada@example.com",
            name: "Ada",
            password: "password1",
        });

        const response = await request(app).post("/api/auth/login").send({
            email: "ada@example.com",
            password: "password1",
        });

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            user: {
                id: (signup.body as { id: string }).id,
                email: "ada@example.com",
                name: "Ada",
            },
            accessToken: expect.any(String) as string,
        });
        expect(response.body).not.toHaveProperty("passwordHash");
        expect(response.body).not.toHaveProperty("refreshToken");

        const cookies = response.headers["set-cookie"];
        expect(cookies).toEqual(
            expect.arrayContaining([expect.stringMatching(/^refreshToken=.+HttpOnly/) as string]),
        );
    });

    it("returns 401 for a wrong password", async () => {
        await request(app).post("/api/auth/register").send({
            email: "ada@example.com",
            name: "Ada",
            password: "password1",
        });

        const response = await request(app).post("/api/auth/login").send({
            email: "ada@example.com",
            password: "wrong-password",
        });

        expect(response.status).toBe(401);
        expect(response.body).toEqual({ error: "Invalid email or password" });
    });

    it("returns 401 for an unknown email", async () => {
        const response = await request(app).post("/api/auth/login").send({
            email: "nobody@example.com",
            password: "password1",
        });

        expect(response.status).toBe(401);
        expect(response.body).toEqual({ error: "Invalid email or password" });
    });

    it("returns 400 for a bad body", async () => {
        const response = await request(app).post("/api/auth/login").send({
            email: "not-an-email",
            password: "",
        });

        const body = response.body as { error: string; fields?: unknown };

        expect(response.status).toBe(400);
        expect(body.error).toBe("Invalid request");
        expect(body.fields).toBeDefined();
    });
});

function refreshCookie(headers: Record<string, unknown>): string {
    const cookies = headers["set-cookie"] as string[] | undefined;
    const cookie = cookies?.find((value) => value.startsWith("refreshToken="));

    if (cookie === undefined) {
        throw new Error("no refresh cookie was set");
    }

    return cookie.split(";")[0] ?? cookie;
}

async function signIn(): Promise<string> {
    await request(app).post("/api/auth/register").send({
        email: "ada@example.com",
        name: "Ada",
        password: "password1",
    });
    const login = await request(app).post("/api/auth/login").send({
        email: "ada@example.com",
        password: "password1",
    });

    return refreshCookie(login.headers);
}

describe("POST /api/auth/refresh", () => {
    beforeEach(async () => {
        await resetDatabase();
    });

    it("returns a new access token and rotates the cookie", async () => {
        const cookie = await signIn();

        const response = await request(app).post("/api/auth/refresh").set("Cookie", cookie);
        const body = response.body as { accessToken: string };

        expect(response.status).toBe(200);
        expect(body.accessToken).toEqual(expect.any(String) as string);
        expect(refreshCookie(response.headers)).not.toBe(cookie);
    });

    it("returns 401 without a cookie", async () => {
        await signIn();

        const response = await request(app).post("/api/auth/refresh");

        expect(response.status).toBe(401);
    });

    it("returns 401 for an unknown token", async () => {
        await signIn();

        const response = await request(app)
            .post("/api/auth/refresh")
            .set("Cookie", "refreshToken=not-a-real-token");

        expect(response.status).toBe(401);
    });

    async function spentLongAgo(): Promise<void> {
        await prisma.refreshToken.updateMany({
            where: { usedAt: { not: null } },
            data: { usedAt: new Date(Date.now() - 31_000) },
        });
    }

    function refresh(cookie: string) {
        return request(app).post("/api/auth/refresh").set("Cookie", cookie);
    }

    it("keeps the session when a reload sends the old token again", async () => {
        const first = await signIn();

        const rotated = await refresh(first);
        const again = await refresh(first);

        expect(again.status).toBe(200);
        expect(refreshCookie(again.headers)).not.toBe(refreshCookie(rotated.headers));
        expect((await refresh(refreshCookie(rotated.headers))).status).toBe(200);
        expect((await refresh(refreshCookie(again.headers))).status).toBe(200);
        expect(await prisma.session.count()).toBe(1);
    });

    it("answers every tab that refreshes at once", async () => {
        const cookie = await signIn();

        const responses = await Promise.all(Array.from({ length: 40 }, () => refresh(cookie)));

        expect(responses.map((response) => response.status)).toEqual(Array(40).fill(200));
        const cookies = responses.map((response) => refreshCookie(response.headers));
        expect(new Set(cookies).size).toBe(40);
        expect((await refresh(cookies[7] ?? "")).status).toBe(200);
    });

    it("kills the whole session when an old token is replayed", async () => {
        const first = await signIn();

        const rotated = await refresh(first);
        const second = refreshCookie(rotated.headers);
        await spentLongAgo();

        const replay = await refresh(first);
        const afterReplay = await refresh(second);

        expect(replay.status).toBe(401);
        expect(afterReplay.status).toBe(401);
    });

    it("doesn't stretch the time an old token works by using it again", async () => {
        const cookie = await signIn();
        await refresh(cookie);
        const spent = await prisma.refreshToken.findFirstOrThrow({
            where: { usedAt: { not: null } },
        });

        await refresh(cookie);

        expect(
            (await prisma.refreshToken.findUniqueOrThrow({ where: { id: spent.id } })).usedAt,
        ).toEqual(spent.usedAt);
    });

    it("refuses a token spent a moment ago once the session is over", async () => {
        const cookie = await signIn();
        const ends = [
            { revokedAt: new Date() },
            { revokedAt: null, expiresAt: new Date(Date.now() - 1000) },
        ];
        await refresh(cookie);

        for (const data of ends) {
            await prisma.session.updateMany({ data });

            expect((await refresh(cookie)).status).toBe(401);
        }

        await prisma.user.deleteMany();

        expect((await refresh(cookie)).status).toBe(401);
    });

    async function whileEnding(
        cookie: string,
        end: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) {
        const { pending } = await prisma.$transaction(async (tx) => {
            await end(tx);
            const pending = Promise.resolve(refresh(cookie));
            await untilWaitingForLock();

            return { pending };
        });

        return pending;
    }

    it.each([
        [
            "sign-out",
            (tx: Prisma.TransactionClient) =>
                tx.session.updateMany({ data: { revokedAt: new Date() } }),
        ],
        ["account deletion", (tx: Prisma.TransactionClient) => tx.user.deleteMany()],
    ])("lets %s win when it races with a refresh", async (_name, end) => {
        const cookie = await signIn();

        expect((await whileEnding(cookie, end)).status).toBe(401);
        expect(await prisma.refreshToken.count({ where: { usedAt: null } })).toBeLessThanOrEqual(1);
        expect(await prisma.session.count({ where: { revokedAt: null } })).toBe(0);
    });
});

describe("POST /api/auth/logout", () => {
    beforeEach(async () => {
        await resetDatabase();
    });

    it("returns 204 and clears the cookie", async () => {
        const cookie = await signIn();

        const response = await request(app).post("/api/auth/logout").set("Cookie", cookie);
        const cleared = response.headers["set-cookie"] as unknown as string[];

        expect(response.status).toBe(204);
        expect(cleared.join(";")).toMatch(/refreshToken=;/);
        expect(cleared.join(";")).toMatch(/Path=\/api\/auth/);
    });

    it("stops the refresh token from working", async () => {
        const cookie = await signIn();

        await request(app).post("/api/auth/logout").set("Cookie", cookie);
        const response = await request(app).post("/api/auth/refresh").set("Cookie", cookie);

        expect(response.status).toBe(401);
    });

    it("returns 204 without a cookie", async () => {
        const response = await request(app).post("/api/auth/logout");

        expect(response.status).toBe(204);
    });

    it("returns 204 for an unknown token", async () => {
        const response = await request(app)
            .post("/api/auth/logout")
            .set("Cookie", "refreshToken=not-a-real-token");

        expect(response.status).toBe(204);
    });
});

function forgot(email: string) {
    return request(app).post("/api/auth/forgot-password").send({ email });
}

function reset(token: string, password: string) {
    return request(app).post("/api/auth/reset-password").send({ token, password });
}

function login(password: string) {
    return request(app).post("/api/auth/login").send({ email: "ada@example.com", password });
}

async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 200));
}

async function mailedToken(): Promise<string> {
    await vi.waitFor(() => expect(sendMailMock).toHaveBeenCalledOnce());
    const text = sendMailMock.mock.calls[0]?.[0].text ?? "";
    const token = /reset-password\?token=([\w-]+)/.exec(text)?.[1];

    if (token === undefined) {
        throw new Error("no reset link in the mail");
    }

    return token;
}

async function insertResetToken(overrides: { expiresAt?: Date; usedAt?: Date } = {}) {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "ada@example.com" } });
    const token = randomToken();
    await prisma.passwordResetToken.create({
        data: {
            userId: user.id,
            tokenHash: hashToken(token),
            expiresAt: overrides.expiresAt ?? new Date(Date.now() + 60 * 60 * 1000),
            usedAt: overrides.usedAt ?? null,
        },
    });
    return token;
}

describe("POST /api/auth/forgot-password", () => {
    beforeEach(async () => {
        await resetDatabase();
        sendMailMock.mockReset();
        sendMailMock.mockResolvedValue(undefined);
    });

    it("mails a reset link to an existing account", async () => {
        await signIn();

        const response = await forgot("Ada@Example.com");
        const token = await mailedToken();
        const stored = await prisma.passwordResetToken.findFirstOrThrow();

        expect(response.status).toBe(202);
        expect(sendMailMock.mock.calls[0]?.[0]).toMatchObject({
            to: "ada@example.com",
            subject: "Reset your Visor password",
        });
        expect(stored.tokenHash).toBe(hashToken(token));
        expect(stored.tokenHash).not.toBe(token);
    });

    it("answers the same for an unknown email and sends nothing", async () => {
        const response = await forgot("nobody@example.com");
        await settle();

        expect(response.status).toBe(202);
        expect(response.text).toBe("");
        expect(sendMailMock).not.toHaveBeenCalled();
        expect(await prisma.passwordResetToken.count()).toBe(0);
    });

    it("sends only one mail for repeated requests within the cooldown", async () => {
        await signIn();

        await forgot("ada@example.com");
        await mailedToken();
        const second = await forgot("ada@example.com");
        await settle();

        expect(second.status).toBe(202);
        expect(sendMailMock).toHaveBeenCalledOnce();
        expect(await prisma.passwordResetToken.count()).toBe(1);
    });

    it("still answers 202 and keeps no token when the mail fails", async () => {
        await signIn();
        sendMailMock.mockRejectedValueOnce(new Error("smtp down"));

        const response = await forgot("ada@example.com");
        await vi.waitFor(() => expect(sendMailMock).toHaveBeenCalledOnce());
        await settle();

        expect(response.status).toBe(202);
        expect(await prisma.passwordResetToken.count()).toBe(0);
    });

    it("keeps the link someone already has when the mail for a new one fails", async () => {
        await signIn();
        const token = await insertResetToken();
        await prisma.passwordResetToken.updateMany({
            data: { createdAt: new Date(Date.now() - 2 * 60 * 1000) },
        });
        sendMailMock.mockRejectedValueOnce(new Error("smtp down"));

        await forgot("ada@example.com");
        await vi.waitFor(() => expect(sendMailMock).toHaveBeenCalledOnce());
        await settle();

        expect((await reset(token, "new-password1")).status).toBe(204);
    });

    it("stops the earlier link once a new one is mailed", async () => {
        await signIn();
        const token = await insertResetToken();
        await prisma.passwordResetToken.updateMany({
            data: { createdAt: new Date(Date.now() - 2 * 60 * 1000) },
        });

        await forgot("ada@example.com");
        const next = await mailedToken();
        await settle();

        expect((await reset(token, "new-password1")).status).toBe(400);
        expect((await reset(next, "new-password1")).status).toBe(204);
    });

    it("sends one email when many requests arrive at the same moment", async () => {
        await signIn();
        await Promise.all(
            Array.from({ length: 10 }, () => prisma.$queryRaw`SELECT 1 FROM pg_sleep(0.05)`),
        );

        await Promise.all(Array.from({ length: 6 }, () => forgot("ada@example.com")));
        await vi.waitFor(() => expect(sendMailMock).toHaveBeenCalled());
        await settle();

        expect(sendMailMock).toHaveBeenCalledOnce();
        expect(await prisma.passwordResetToken.count()).toBe(1);
    });

    it("returns 400 for a bad email", async () => {
        const response = await forgot("not-an-email");

        expect(response.status).toBe(400);
    });
});

describe("POST /api/auth/reset-password", () => {
    beforeEach(async () => {
        await resetDatabase();
        sendMailMock.mockReset();
        sendMailMock.mockResolvedValue(undefined);
    });

    it("sets the new password from a mailed link", async () => {
        await signIn();
        await forgot("ada@example.com");
        const token = await mailedToken();

        const response = await reset(token, "new-password1");

        expect(response.status).toBe(204);
        expect((await login("new-password1")).status).toBe(200);
        expect((await login("password1")).status).toBe(401);
    });

    it("signs out every existing session", async () => {
        const cookie = await signIn();
        const token = await insertResetToken();

        await reset(token, "new-password1");
        const refresh = await request(app).post("/api/auth/refresh").set("Cookie", cookie);

        expect(refresh.status).toBe(401);
        expect(await prisma.session.count({ where: { revokedAt: null } })).toBe(0);
    });

    it("works only once", async () => {
        await signIn();
        const token = await insertResetToken();

        const first = await reset(token, "new-password1");
        const second = await reset(token, "other-password1");

        expect(first.status).toBe(204);
        expect(second.status).toBe(400);
        expect(second.body).toEqual({ error: "Invalid or expired reset link" });
        expect((await login("new-password1")).status).toBe(200);
    });

    it("rejects an expired link", async () => {
        await signIn();
        const token = await insertResetToken({ expiresAt: new Date(Date.now() - 1000) });

        const response = await reset(token, "new-password1");

        expect(response.status).toBe(400);
        expect((await login("password1")).status).toBe(200);
    });

    it("rejects an already used link", async () => {
        await signIn();
        const token = await insertResetToken({ usedAt: new Date() });

        const response = await reset(token, "new-password1");

        expect(response.status).toBe(400);
    });

    it("rejects an unknown token", async () => {
        await signIn();

        const response = await reset(randomToken(), "new-password1");

        expect(response.status).toBe(400);
        expect((await login("password1")).status).toBe(200);
    });

    it("returns 400 for a short password and keeps the link usable", async () => {
        await signIn();
        const token = await insertResetToken();

        const short = await reset(token, "short");
        const valid = await reset(token, "new-password1");

        expect(short.status).toBe(400);
        expect(valid.status).toBe(204);
    });

    it.each([
        [
            "the password is reset",
            (tx: Prisma.TransactionClient) => tx.user.updateMany({ data: { passwordHash: "new" } }),
        ],
        ["the account is deleted", (tx: Prisma.TransactionClient) => tx.user.deleteMany()],
    ])("signs nobody in with the old password while %s", async (_name, change) => {
        await signIn();
        await prisma.session.deleteMany();

        const { pending } = await prisma.$transaction(async (tx) => {
            await change(tx);
            const pending = Promise.resolve(login("password1"));
            await Promise.race([pending, untilWaitingForLock()]);

            return { pending };
        });

        expect((await pending).status).toBe(401);
        expect(await prisma.session.count()).toBe(0);
    });
});
