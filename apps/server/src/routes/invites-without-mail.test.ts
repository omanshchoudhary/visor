import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { sendMail } from "../services/mailer.ts";
import { createOrganization, signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

vi.mock("../config.ts", async (original) => ({
    ...(await original<typeof import("../config.ts")>()),
    canSendMail: false,
}));
vi.mock("../services/mailer.ts", () => ({ sendMail: vi.fn() }));

describe("invites on a server without mail settings", () => {
    beforeEach(async () => {
        await resetDatabase();
    });

    it("says why it can't invite", async () => {
        const owner = await signUp("owner@example.com");
        const organizationId = await createOrganization(owner, "Acme");

        const response = await request(app)
            .post(`/api/orgs/${organizationId}/invites`)
            .set("Authorization", `Bearer ${owner.token}`)
            .send({ email: "bob@example.com", role: "MEMBER" });

        expect(response.status).toBe(409);
        expect(response.body).toEqual({
            error: "This server can't send email, so it can't invite anyone",
        });
        expect(vi.mocked(sendMail)).not.toHaveBeenCalled();
        expect(await prisma.invite.count()).toBe(0);
    });
});
