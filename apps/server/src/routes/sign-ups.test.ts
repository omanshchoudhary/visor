import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { sendMail } from "../services/mailer.ts";
import { createOrganization, signUp } from "../test/api.ts";
import type { Account } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

vi.hoisted(() => {
    process.env.SIGN_UPS = "invite";
    process.env.INGEST_DAILY_EVENT_LIMIT = "";
});

vi.mock("../services/mailer.ts", () => ({ sendMail: vi.fn() }));

const sendMailMock = vi.mocked(sendMail);

const register = (email: string, inviteToken?: string) =>
    request(app)
        .post("/api/auth/register")
        .send({ email, name: "Tester", password: "password1", inviteToken });

async function invite(owner: Account, email: string): Promise<string> {
    const organizationId = await createOrganization(owner, "Acme");
    await request(app)
        .post(`/api/orgs/${organizationId}/invites`)
        .set("Authorization", `Bearer ${owner.token}`)
        .send({ email, role: "MEMBER" });

    const text = sendMailMock.mock.lastCall?.[0].text ?? "";
    return /token=([\w-]+)/.exec(text)?.[1] ?? "";
}

describe("sign-ups by invite only", () => {
    beforeEach(async () => {
        await resetDatabase();
        sendMailMock.mockReset();
        sendMailMock.mockResolvedValue(undefined);
    });

    it("lets the first account in and refuses the next one", async () => {
        expect((await register("owner@example.com")).status).toBe(201);

        const next = await register("stranger@example.com");
        expect(next.status).toBe(403);
        expect(next.body).toMatchObject({
            error: expect.stringContaining("invite only") as string,
        });
        expect(await prisma.user.count()).toBe(1);
    });

    it("lets only one in when many try to be first", async () => {
        const statuses = await Promise.all(
            Array.from({ length: 8 }, async (_, index) => {
                return (await register(`racer${index}@example.com`)).status;
            }),
        );

        expect(statuses.filter((status) => status === 201)).toHaveLength(1);
        expect(await prisma.user.count()).toBe(1);
    });

    it("lets an invited person sign up and join", async () => {
        const token = await invite(await signUp("owner@example.com"), "friend@example.com");
        expect(token).not.toBe("");

        expect((await register("Friend@Example.com", token)).status).toBe(201);

        const login = await request(app)
            .post("/api/auth/login")
            .send({ email: "friend@example.com", password: "password1" });
        const { accessToken } = login.body as { accessToken: string };
        const accepted = await request(app)
            .post("/api/invites/accept")
            .set("Authorization", `Bearer ${accessToken}`)
            .send({ token });
        expect(accepted.status).toBe(200);
    });

    it("refuses an invite for someone else, a made-up one and an expired one", async () => {
        const token = await invite(await signUp("owner@example.com"), "friend@example.com");

        expect((await register("stranger@example.com", token)).status).toBe(403);
        expect((await register("friend@example.com", "made-up")).status).toBe(403);
        expect((await register("friend@example.com")).status).toBe(403);

        await prisma.invite.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
        expect((await register("friend@example.com", token)).status).toBe(403);
    });

    it("doesn't tell a stranger which emails have an account", async () => {
        await signUp("owner@example.com");

        const known = await register("owner@example.com");
        const unknown = await register("nobody@example.com");
        expect(known.status).toBe(403);
        expect(known.body).toEqual(unknown.body);
    });
});
