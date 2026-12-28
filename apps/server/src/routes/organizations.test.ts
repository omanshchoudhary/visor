import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { hashToken } from "../services/tokens.ts";
import { addMember, createOrganization, signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

async function insertInvite(
    organizationId: string,
    email: string,
    expiresAt = new Date(Date.now() + 60_000),
): Promise<string> {
    const token = randomUUID();

    await prisma.invite.create({
        data: {
            organizationId,
            email,
            role: "MEMBER",
            tokenHash: hashToken(token),
            expiresAt,
        },
    });

    return token;
}

describe("organization routes", () => {
    beforeEach(async () => {
        await resetDatabase();
    });

    it("creates an organization with the creator as admin", async () => {
        const owner = await signUp("owner@example.com");

        const response = await request(app)
            .post("/api/orgs")
            .set("Authorization", `Bearer ${owner.token}`)
            .send({ name: "Acme" });

        expect(response.status).toBe(201);
        expect(response.body).toEqual({
            id: expect.any(String) as string,
            name: "Acme",
            role: "ADMIN",
            createdAt: expect.any(String) as string,
        });
    });

    it("returns 400 for a blank name", async () => {
        const owner = await signUp("owner@example.com");

        const response = await request(app)
            .post("/api/orgs")
            .set("Authorization", `Bearer ${owner.token}`)
            .send({ name: "" });

        expect(response.status).toBe(400);
    });

    it("lists only the organizations you belong to", async () => {
        const owner = await signUp("owner@example.com");
        const stranger = await signUp("stranger@example.com");
        await createOrganization(owner, "Acme");
        await createOrganization(owner, "Globex");
        await createOrganization(stranger, "Initech");

        const response = await request(app)
            .get("/api/orgs")
            .set("Authorization", `Bearer ${owner.token}`);
        const body = response.body as { name: string }[];

        expect(response.status).toBe(200);
        expect(body.map((organization) => organization.name).sort()).toEqual(["Acme", "Globex"]);
    });

    it("lists organizations in the order you joined them", async () => {
        const owner = await signUp("owner@example.com");
        const names = ["1", "2", "3", "4", "5", "6"];

        for (const [index, name] of names.entries()) {
            const organizationId = await createOrganization(owner, name);
            await prisma.membership.updateMany({
                where: { organizationId },
                data: { createdAt: new Date(Date.now() - index * 60_000) },
            });
        }

        const response = await request(app)
            .get("/api/orgs")
            .set("Authorization", `Bearer ${owner.token}`);

        expect((response.body as { name: string }[]).map(({ name }) => name)).toEqual(
            names.toReversed(),
        );
    });

    it("returns an organization you belong to", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const response = await request(app)
            .get(`/api/orgs/${organizationId}`)
            .set("Authorization", `Bearer ${owner.token}`);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            id: organizationId,
            name: "Acme",
            role: "ADMIN",
            createdAt: expect.any(String) as string,
        });
    });

    it("hides another organization behind a 404", async () => {
        const owner = await signUp("owner@example.com");
        const stranger = await signUp("stranger@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const response = await request(app)
            .get(`/api/orgs/${organizationId}`)
            .set("Authorization", `Bearer ${stranger.token}`);

        expect(response.status).toBe(404);
        expect(response.body).toEqual({ error: "Organization not found" });
    });

    it("lets an admin rename an organization", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const response = await request(app)
            .patch(`/api/orgs/${organizationId}`)
            .set("Authorization", `Bearer ${owner.token}`)
            .send({ name: "Acme Corp" });

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            id: organizationId,
            name: "Acme Corp",
            role: "ADMIN",
            createdAt: expect.any(String) as string,
        });
    });

    it("returns 403 when a member tries to rename or delete", async () => {
        const owner = await signUp("owner@example.com");
        const member = await signUp("member@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await addMember(member, organizationId, "MEMBER");

        const renamed = await request(app)
            .patch(`/api/orgs/${organizationId}`)
            .set("Authorization", `Bearer ${member.token}`)
            .send({ name: "Not Acme" });
        const deleted = await request(app)
            .delete(`/api/orgs/${organizationId}`)
            .set("Authorization", `Bearer ${member.token}`);

        expect(renamed.status).toBe(403);
        expect(deleted.status).toBe(403);
    });

    it("returns 403 when a member tries to create an invite", async () => {
        const owner = await signUp("owner@example.com");
        const member = await signUp("member@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await addMember(member, organizationId, "MEMBER");

        const response = await request(app)
            .post(`/api/orgs/${organizationId}/invites`)
            .set("Authorization", `Bearer ${member.token}`)
            .send({ email: "invitee@example.com", role: "MEMBER" });

        expect(response.status).toBe(403);
        expect(response.body).toEqual({ error: "Forbidden" });
    });

    it("returns 403 when a member tries to list invites", async () => {
        const owner = await signUp("owner@example.com");
        const member = await signUp("member@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await addMember(member, organizationId, "MEMBER");

        const response = await request(app)
            .get(`/api/orgs/${organizationId}/invites`)
            .set("Authorization", `Bearer ${member.token}`);

        expect(response.status).toBe(403);
        expect(response.body).toEqual({ error: "Forbidden" });
    });

    it("lists organization invites without exposing their token hashes", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await prisma.invite.create({
            data: {
                organizationId,
                email: "invitee@example.com",
                role: "MEMBER",
                tokenHash: "invite-token-hash",
                invitedById: owner.userId,
                expiresAt: new Date(Date.now() + 60_000),
            },
        });

        const response = await request(app)
            .get(`/api/orgs/${organizationId}/invites`)
            .set("Authorization", `Bearer ${owner.token}`);
        const invites = response.body as {
            email: string;
            role: string;
            acceptedAt: string | null;
            tokenHash?: string;
        }[];

        expect(response.status).toBe(200);
        expect(invites).toHaveLength(1);
        expect(invites[0]).toMatchObject({
            email: "invitee@example.com",
            role: "MEMBER",
            acceptedAt: null,
        });
        expect(invites[0]).not.toHaveProperty("tokenHash");
    });

    it("lets an admin revoke a pending invite", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const invite = await prisma.invite.create({
            data: {
                organizationId,
                email: "invitee@example.com",
                role: "MEMBER",
                tokenHash: "invite-token-hash",
                invitedById: owner.userId,
                expiresAt: new Date(Date.now() + 60_000),
            },
        });

        const response = await request(app)
            .delete(`/api/orgs/${organizationId}/invites/${invite.id}`)
            .set("Authorization", `Bearer ${owner.token}`);

        expect(response.status).toBe(204);
        expect(await prisma.invite.findUnique({ where: { id: invite.id } })).toBeNull();
    });

    it("returns 404 when an admin tries to revoke an invite from another organization", async () => {
        const owner = await signUp("owner@example.com");
        const otherOwner = await signUp("other-owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const otherOrganizationId = await createOrganization(otherOwner, "Initech");
        const invite = await prisma.invite.create({
            data: {
                organizationId: otherOrganizationId,
                email: "invitee@example.com",
                role: "MEMBER",
                tokenHash: "invite-token-hash",
                invitedById: otherOwner.userId,
                expiresAt: new Date(Date.now() + 60_000),
            },
        });

        const response = await request(app)
            .delete(`/api/orgs/${organizationId}/invites/${invite.id}`)
            .set("Authorization", `Bearer ${owner.token}`);

        expect(response.status).toBe(404);
        expect(response.body).toEqual({ error: "Invite not found" });
        expect(await prisma.invite.findUnique({ where: { id: invite.id } })).not.toBeNull();
    });

    it("accepts a valid invite for the signed-in user and rejects replay", async () => {
        const owner = await signUp("owner@example.com");
        const invitee = await signUp("invitee@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const token = await insertInvite(organizationId, "invitee@example.com");

        const accepted = await request(app)
            .post("/api/invites/accept")
            .set("Authorization", `Bearer ${invitee.token}`)
            .send({ token });
        const membership = await prisma.membership.findUnique({
            where: { userId_organizationId: { userId: invitee.userId, organizationId } },
        });
        const storedInvite = await prisma.invite.findUniqueOrThrow({
            where: { tokenHash: hashToken(token) },
            select: { acceptedAt: true },
        });
        const replay = await request(app)
            .post("/api/invites/accept")
            .set("Authorization", `Bearer ${invitee.token}`)
            .send({ token });

        expect(accepted.status).toBe(200);
        expect(accepted.body).toMatchObject({
            id: organizationId,
            name: "Acme",
            role: "MEMBER",
        });
        expect(membership?.role).toBe("MEMBER");
        expect(storedInvite.acceptedAt).not.toBeNull();
        expect(replay.status).toBe(400);
        expect(replay.body).toEqual({ error: "Invalid or expired invite" });
    });

    it("rejects an invalid invite token", async () => {
        const invitee = await signUp("invitee@example.com");

        const response = await request(app)
            .post("/api/invites/accept")
            .set("Authorization", `Bearer ${invitee.token}`)
            .send({ token: randomUUID() });

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "Invalid or expired invite" });
    });

    it("returns 409 when the invitee is already a member", async () => {
        const owner = await signUp("owner@example.com");
        const invitee = await signUp("invitee@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await addMember(invitee, organizationId, "VIEWER");
        const token = await insertInvite(organizationId, "invitee@example.com");

        const response = await request(app)
            .post("/api/invites/accept")
            .set("Authorization", `Bearer ${invitee.token}`)
            .send({ token });
        const membership = await prisma.membership.findUniqueOrThrow({
            where: { userId_organizationId: { userId: invitee.userId, organizationId } },
        });

        expect(response.status).toBe(409);
        expect(membership.role).toBe("VIEWER");
    });

    it("returns 401 when accepting without an access token", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const token = await insertInvite(organizationId, "invitee@example.com");

        const response = await request(app).post("/api/invites/accept").send({ token });
        const invite = await prisma.invite.findUniqueOrThrow({
            where: { tokenHash: hashToken(token) },
        });

        expect(response.status).toBe(401);
        expect(invite.acceptedAt).toBeNull();
    });

    it("rejects an expired invite", async () => {
        const owner = await signUp("owner@example.com");
        const invitee = await signUp("invitee@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const token = await insertInvite(
            organizationId,
            "invitee@example.com",
            new Date(Date.now() - 60_000),
        );

        const response = await request(app)
            .post("/api/invites/accept")
            .set("Authorization", `Bearer ${invitee.token}`)
            .send({ token });

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "Invalid or expired invite" });
        expect(
            await prisma.membership.findUnique({
                where: { userId_organizationId: { userId: invitee.userId, organizationId } },
            }),
        ).toBeNull();
    });

    it("rejects an invite when the signed-in user's email does not match", async () => {
        const owner = await signUp("owner@example.com");
        const invitee = await signUp("invitee@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        const token = await insertInvite(organizationId, "someone-else@example.com");

        const response = await request(app)
            .post("/api/invites/accept")
            .set("Authorization", `Bearer ${invitee.token}`)
            .send({ token });

        expect(response.status).toBe(403);
        expect(response.body).toEqual({ error: "Invite email does not match your account" });
        expect(
            await prisma.membership.findUnique({
                where: { userId_organizationId: { userId: invitee.userId, organizationId } },
            }),
        ).toBeNull();
    });

    it("lets a member read the organization", async () => {
        const owner = await signUp("owner@example.com");
        const member = await signUp("member@example.com");
        const organizationId = await createOrganization(owner, "Acme");
        await addMember(member, organizationId, "MEMBER");

        const response = await request(app)
            .get(`/api/orgs/${organizationId}`)
            .set("Authorization", `Bearer ${member.token}`);
        const body = response.body as { role: string };

        expect(response.status).toBe(200);
        expect(body.role).toBe("MEMBER");
    });

    it("lets an admin delete an organization", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const deleted = await request(app)
            .delete(`/api/orgs/${organizationId}`)
            .set("Authorization", `Bearer ${owner.token}`);
        const afterDelete = await request(app)
            .get(`/api/orgs/${organizationId}`)
            .set("Authorization", `Bearer ${owner.token}`);

        expect(deleted.status).toBe(204);
        expect(afterDelete.status).toBe(404);
        expect(await prisma.membership.count()).toBe(0);
    });

    it("returns 401 when the account was deleted but its access token hasn't expired", async () => {
        const { token } = await signUp("gone@example.com");
        await request(app).delete("/api/users/me").set("Authorization", `Bearer ${token}`);

        const response = await request(app)
            .post("/api/orgs")
            .set("Authorization", `Bearer ${token}`)
            .send({ name: "Acme" });

        expect(response.status).toBe(401);
        expect(await prisma.organization.count()).toBe(0);
    });

    it("returns 401 without an access token", async () => {
        const response = await request(app).get("/api/orgs");

        expect(response.status).toBe(401);
    });
});
