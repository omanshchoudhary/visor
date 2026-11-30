import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { sendMail } from "../services/mailer.ts";
import { addMember, createOrganization, signUp, type Account } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

vi.mock("../services/mailer.ts", () => ({ sendMail: vi.fn() }));

const sendMailMock = vi.mocked(sendMail);

function invite(account: Account, organizationId: string, email: string, role = "MEMBER") {
    return request(app)
        .post(`/api/orgs/${organizationId}/invites`)
        .set("Authorization", `Bearer ${account.token}`)
        .send({ email, role });
}

describe("POST /api/orgs/:organizationId/invites", () => {
    beforeEach(async () => {
        await resetDatabase();
        sendMailMock.mockReset();
        sendMailMock.mockResolvedValue(undefined);
    });

    it("creates an invite and mails the link", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const response = await invite(owner, organizationId, "Bob@Example.com");

        expect(response.status).toBe(201);
        expect(response.body).toEqual({
            id: expect.any(String) as string,
            email: "bob@example.com",
            role: "MEMBER",
            expiresAt: expect.any(String) as string,
            acceptedAt: null,
            createdAt: expect.any(String) as string,
        });
        expect(sendMailMock).toHaveBeenCalledOnce();
        expect(sendMailMock.mock.calls[0]?.[0]).toMatchObject({
            to: "bob@example.com",
            subject: "You're invited to Acme on Visor",
            text: expect.stringMatching(/\/invites\/accept\?token=[\w-]{43}/) as string,
        });
    });

    it("stores only the hash of the mailed token", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        await invite(owner, organizationId, "bob@example.com");

        const token = /token=([\w-]+)/.exec(sendMailMock.mock.calls[0]?.[0].text ?? "")?.[1];
        const row = await prisma.invite.findFirstOrThrow({ where: { organizationId } });

        expect(token).toBeDefined();
        expect(row.tokenHash).not.toBe(token);
        expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("expires the invite in seven days", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const response = await invite(owner, organizationId, "bob@example.com");
        const body = response.body as { expiresAt: string; createdAt: string };
        const lifetime = Date.parse(body.expiresAt) - Date.parse(body.createdAt);

        expect(Math.abs(lifetime - 7 * 24 * 60 * 60 * 1000)).toBeLessThan(5_000);
    });

    it("hides another organization behind a 404", async () => {
        const owner = await signUp("owner@example.com");
        const stranger = await signUp("stranger@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const response = await invite(stranger, organizationId, "bob@example.com");

        expect(response.status).toBe(404);
        expect(await prisma.invite.count()).toBe(0);
        expect(sendMailMock).not.toHaveBeenCalled();
    });

    it("returns 409 for someone already in the organization", async () => {
        const owner = await signUp("owner@example.com");
        const member = await signUp("member@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await addMember(member, organizationId, "MEMBER");

        const response = await invite(owner, organizationId, "Member@Example.com");

        expect(response.status).toBe(409);
        expect(await prisma.invite.count()).toBe(0);
        expect(sendMailMock).not.toHaveBeenCalled();
    });

    it("invites someone who belongs to a different organization", async () => {
        const owner = await signUp("owner@example.com");
        const other = await signUp("other@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await createOrganization(other, "Globex");

        const response = await invite(owner, organizationId, "other@example.com");

        expect(response.status).toBe(201);
    });

    it("replaces a pending invite when the same person is invited again", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const first = await invite(owner, organizationId, "bob@example.com", "MEMBER");
        const second = await invite(owner, organizationId, "bob@example.com", "VIEWER");

        const rows = await prisma.invite.findMany({ where: { organizationId } });

        expect(second.status).toBe(201);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.id).toBe((second.body as { id: string }).id);
        expect(rows[0]?.id).not.toBe((first.body as { id: string }).id);
        expect(rows[0]?.role).toBe("VIEWER");
    });

    it("leaves no invite behind when the mail fails", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        sendMailMock.mockRejectedValueOnce(new Error("smtp down"));

        const response = await invite(owner, organizationId, "bob@example.com");

        expect(response.status).toBe(500);
        expect(await prisma.invite.count()).toBe(0);
    });

    it("returns 400 for an invalid email or role", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const badEmail = await invite(owner, organizationId, "not-an-email");
        const badRole = await invite(owner, organizationId, "bob@example.com", "OWNER");

        expect(badEmail.status).toBe(400);
        expect(badRole.status).toBe(400);
        expect(sendMailMock).not.toHaveBeenCalled();
    });
});
