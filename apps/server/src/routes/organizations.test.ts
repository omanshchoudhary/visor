import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { addMember, createOrganization, signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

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

    it("returns 401 without an access token", async () => {
        const response = await request(app).get("/api/orgs");

        expect(response.status).toBe(401);
    });
});
