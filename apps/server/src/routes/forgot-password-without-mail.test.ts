import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import { sendMail } from "../services/mailer.ts";
import { signUp } from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";

vi.mock("../config.ts", async (original) => ({
    ...(await original<typeof import("../config.ts")>()),
    canSendMail: false,
}));
vi.mock("../services/mailer.ts", () => ({ sendMail: vi.fn() }));

describe("password reset on a server without mail settings", () => {
    beforeEach(async () => {
        await resetDatabase();
        vi.mocked(sendMail).mockReset();
    });

    it.each(["ada@example.com", "nobody@example.com"])(
        "says why it can't reset for %s",
        async (email) => {
            if (email === "ada@example.com") {
                await signUp(email);
            }

            const response = await request(app).post("/api/auth/forgot-password").send({ email });

            expect(response.status).toBe(409);
            expect(response.body).toEqual({
                error: "This server can't send email, so it can't reset passwords",
            });
            expect(vi.mocked(sendMail)).not.toHaveBeenCalled();
            expect(await prisma.passwordResetToken.count()).toBe(0);
        },
    );
});
