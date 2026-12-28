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

        expect(response.status).toBe(502);
        expect(response.body).toEqual({
            error: "The invite email couldn't be sent. Check the mail settings",
        });
        expect(await prisma.invite.count()).toBe(0);
    });

    it("keeps the invite someone already has when the mail for a new one fails", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const first = await invite(owner, organizationId, "bob@example.com");
        sendMailMock.mockRejectedValueOnce(new Error("smtp down"));

        const second = await invite(owner, organizationId, "bob@example.com", "ADMIN");

        expect(second.status).toBe(502);
        expect(await prisma.invite.findMany({ select: { id: true, role: true } })).toEqual([
            { id: (first.body as { id: string }).id, role: "MEMBER" },
        ]);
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

describe("GET /api/orgs/:organizationId/invites", () => {
    beforeEach(async () => {
        await resetDatabase();
        sendMailMock.mockReset();
        sendMailMock.mockResolvedValue(undefined);
    });

    function list(account: Account, organizationId: string) {
        return request(app)
            .get(`/api/orgs/${organizationId}/invites`)
            .set("Authorization", `Bearer ${account.token}`);
    }

    it("lists pending invites newest first without the token hash", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await invite(owner, organizationId, "first@example.com");
        await invite(owner, organizationId, "second@example.com", "VIEWER");

        const response = await list(owner, organizationId);
        const body = response.body as Record<string, unknown>[];

        expect(response.status).toBe(200);
        expect(body.map((row) => row.email)).toEqual(["second@example.com", "first@example.com"]);
        expect(body[0]).toEqual({
            id: expect.any(String) as string,
            email: "second@example.com",
            role: "VIEWER",
            expiresAt: expect.any(String) as string,
            acceptedAt: null,
            createdAt: expect.any(String) as string,
        });
    });

    it("leaves out accepted invites", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const accepted = await invite(owner, organizationId, "joined@example.com");
        await invite(owner, organizationId, "pending@example.com");
        await prisma.invite.update({
            where: { id: (accepted.body as { id: string }).id },
            data: { acceptedAt: new Date() },
        });

        const response = await list(owner, organizationId);

        expect((response.body as { email: string }[]).map((row) => row.email)).toEqual([
            "pending@example.com",
        ]);
    });

    it("keeps expired invites so they can be sent again", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await invite(owner, organizationId, "late@example.com");
        await prisma.invite.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });

        const response = await list(owner, organizationId);

        expect(response.body).toHaveLength(1);
    });

    it("only lists invites of this organization", async () => {
        const owner = await signUp("owner@example.com");
        const acme = await createOrganization(owner, "Acme");
        const globex = await createOrganization(owner, "Globex");
        await invite(owner, acme, "acme@example.com");
        await invite(owner, globex, "globex@example.com");

        const response = await list(owner, acme);

        expect((response.body as { email: string }[]).map((row) => row.email)).toEqual([
            "acme@example.com",
        ]);
    });

    it("returns 403 for a member and 404 for a stranger", async () => {
        const owner = await signUp("owner@example.com");
        const member = await signUp("member@example.com");
        const stranger = await signUp("stranger@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await addMember(member, organizationId, "MEMBER");

        expect((await list(member, organizationId)).status).toBe(403);
        expect((await list(stranger, organizationId)).status).toBe(404);
    });
});

describe("DELETE /api/orgs/:organizationId/invites/:inviteId", () => {
    beforeEach(async () => {
        await resetDatabase();
        sendMailMock.mockReset();
        sendMailMock.mockResolvedValue(undefined);
    });

    function revoke(account: Account, organizationId: string, inviteId: string) {
        return request(app)
            .delete(`/api/orgs/${organizationId}/invites/${inviteId}`)
            .set("Authorization", `Bearer ${account.token}`);
    }

    it("refuses to revoke an accepted invite", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const created = await invite(owner, organizationId, "bob@example.com");
        const inviteId = (created.body as { id: string }).id;
        await prisma.invite.update({ where: { id: inviteId }, data: { acceptedAt: new Date() } });

        const response = await revoke(owner, organizationId, inviteId);

        expect(response.status).toBe(404);
        expect(await prisma.invite.count()).toBe(1);
    });

    it("returns 403 when a member tries to revoke", async () => {
        const owner = await signUp("owner@example.com");
        const member = await signUp("member@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await addMember(member, organizationId, "MEMBER");
        const created = await invite(owner, organizationId, "bob@example.com");

        const response = await revoke(member, organizationId, (created.body as { id: string }).id);

        expect(response.status).toBe(403);
        expect(await prisma.invite.count()).toBe(1);
    });

    it("refuses a viewer who tries to invite, list or revoke", async () => {
        const owner = await signUp("owner@example.com");
        const viewer = await signUp("viewer@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await addMember(viewer, organizationId, "VIEWER");
        const created = await invite(owner, organizationId, "bob@example.com");
        const inviteId = (created.body as { id: string }).id;

        const invited = await invite(viewer, organizationId, "eve@example.com", "ADMIN");
        const listed = await request(app)
            .get(`/api/orgs/${organizationId}/invites`)
            .set("Authorization", `Bearer ${viewer.token}`);
        const revoked = await revoke(viewer, organizationId, inviteId);

        expect(invited.status).toBe(403);
        expect(listed.status).toBe(403);
        expect(revoked.status).toBe(403);
        expect(await prisma.invite.findMany({ select: { id: true } })).toEqual([{ id: inviteId }]);
        expect(sendMailMock).toHaveBeenCalledTimes(1);
    });

    it("returns 404 for an unknown invite", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const response = await revoke(
            owner,
            organizationId,
            "00000000-0000-0000-0000-000000000000",
        );

        expect(response.status).toBe(404);
    });
});
