import { hash, verify } from "@node-rs/argon2";
import { SignJWT } from "jose";

import { config } from "../config.ts";
import { prisma } from "../db.ts";
import { HttpError } from "../errors.ts";
import type { Prisma } from "../generated/prisma/client.ts";
import { normalizeEmail, throwIfConflict } from "./helpers.ts";
import { sendMail } from "./mailer.ts";
import { accountLoginRateLimiter, loginRateLimiter, signUpRateLimiter } from "./rate-limit.ts";
import { hashToken, randomToken } from "./tokens.ts";
import { inSerializableTransaction } from "./transactions.ts";

const ACCESS_TOKEN_TTL = "15m";
const DUMMY_PASSWORD_HASH =
    "$argon2id$v=19$m=19456,t=2,p=1$6Wv7Ka0rde83OmQgYDo2rg$CPb0YJNr9onAwzEpp2DICN9eLPScOhWywzx4Pr9k/oY";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// a reload or a second tab can send the old cookie again
const REFRESH_REUSE_MS = 30 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;
const RESET_COOLDOWN_MS = 60 * 1000;
const authSecret = new TextEncoder().encode(config.AUTH_SECRET);

async function signAccessToken(userId: string, sessionId: string): Promise<string> {
    return new SignJWT({ sid: sessionId })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(userId)
        .setIssuedAt()
        .setExpirationTime(ACCESS_TOKEN_TTL)
        .sign(authSecret);
}

export type PublicUser = {
    id: string;
    email: string;
    name: string;
};

export type SessionTokens = {
    accessToken: string;
    refreshToken: string;
    refreshTokenExpiresAt: Date;
};

export type RegisterInput = {
    email: string;
    name: string;
    password: string;
    inviteToken?: string | undefined;
};

export type LoginInput = {
    email: string;
    password: string;
};

// the first account needs no invite, or nobody could ever get in
async function requireInvite(
    tx: Prisma.TransactionClient,
    email: string,
    inviteToken: string | undefined,
): Promise<void> {
    if ((await tx.user.findFirst({ select: { id: true } })) === null) {
        return;
    }

    const invite =
        inviteToken === undefined
            ? null
            : await tx.invite.findFirst({
                  where: {
                      tokenHash: hashToken(inviteToken),
                      email,
                      acceptedAt: null,
                      expiresAt: { gt: new Date() },
                  },
                  select: { id: true },
              });

    if (invite === null) {
        throw new HttpError(
            403,
            "Sign-ups are by invite only. Open the link in your invite email and use the address it was sent to, or ask for a new invite.",
        );
    }
}

export async function registerUser(input: RegisterInput): Promise<PublicUser> {
    signUpRateLimiter.consume("all", 1);

    const email = normalizeEmail(input.email);
    const passwordHash = await hash(input.password);

    const create = (tx: Prisma.TransactionClient) =>
        tx.user.create({
            data: {
                email,
                name: input.name,
                passwordHash,
            },
            select: {
                id: true,
                email: true,
                name: true,
            },
        });

    try {
        if (config.SIGN_UPS === "open") {
            return await create(prisma);
        }

        return await inSerializableTransaction(async (tx) => {
            await requireInvite(tx, email, input.inviteToken);
            return create(tx);
        });
    } catch (error) {
        throwIfConflict(error, "Email already taken");
    }
}

export async function verifyCredentials(
    input: LoginInput,
    visitor: string,
): Promise<{ user: PublicUser; passwordHash: string }> {
    const email = normalizeEmail(input.email);
    const attempt = `${visitor} ${email}`;
    loginRateLimiter.consume(attempt, 1);
    accountLoginRateLimiter.consume(email, 1);

    const user = await prisma.user.findUnique({
        where: { email },
        select: { id: true, email: true, name: true, passwordHash: true },
    });

    const passwordMatches = await verify(user?.passwordHash ?? DUMMY_PASSWORD_HASH, input.password);

    if (!user || !passwordMatches) {
        throw new HttpError(401, "Invalid email or password");
    }

    loginRateLimiter.forget(attempt);
    accountLoginRateLimiter.refund(email, 1);

    return {
        user: { id: user.id, email: user.email, name: user.name },
        passwordHash: user.passwordHash,
    };
}

export async function startSession(userId: string, passwordHash: string): Promise<SessionTokens> {
    const refreshToken = randomToken();
    const refreshTokenExpiresAt = new Date(Date.now() + SESSION_TTL_MS);

    const session = await prisma.$transaction(async (tx) => {
        // a reset may have replaced the password since it was checked
        const unchanged = await tx.$queryRaw<unknown[]>`
            SELECT 1 FROM "User"
            WHERE "id" = ${userId} AND "passwordHash" = ${passwordHash}
            FOR SHARE
        `;
        if (unchanged.length === 0) {
            throw new HttpError(401, "Invalid email or password");
        }

        return tx.session.create({
            data: {
                userId,
                expiresAt: refreshTokenExpiresAt,
                refreshTokens: {
                    create: { tokenHash: hashToken(refreshToken) },
                },
            },
        });
    });

    return {
        accessToken: await signAccessToken(userId, session.id),
        refreshToken,
        refreshTokenExpiresAt,
    };
}

export async function rotateRefreshToken(refreshToken: string): Promise<SessionTokens> {
    const tokenHash = hashToken(refreshToken);
    const now = new Date();

    const token = await prisma.refreshToken.findUnique({
        where: { tokenHash },
        select: { id: true, sessionId: true },
    });

    if (!token) {
        throw new HttpError(401, "Invalid refresh token");
    }

    const nextRefreshToken = randomToken();
    const session = await prisma.$transaction(async (tx) => {
        // locked first, so a sign-out can't slip in halfway
        const [live] = await tx.session.updateManyAndReturn({
            where: { id: token.sessionId, revokedAt: null, expiresAt: { gt: now } },
            data: { lastUsedAt: now },
            select: { userId: true, expiresAt: true },
        });
        if (live === undefined) {
            return undefined;
        }

        const spent = await tx.refreshToken.updateMany({
            where: {
                id: token.id,
                usedAt: null,
            },
            data: { usedAt: now },
        });
        if (spent.count !== 1) {
            const justSpent = await tx.refreshToken.count({
                where: { id: token.id, usedAt: { gt: new Date(now.getTime() - REFRESH_REUSE_MS) } },
            });
            if (justSpent !== 1) {
                await tx.session.update({
                    where: { id: token.sessionId },
                    data: { revokedAt: now },
                });
                return undefined;
            }
        }

        await tx.refreshToken.create({
            data: {
                sessionId: token.sessionId,
                tokenHash: hashToken(nextRefreshToken),
                usedAt: null,
            },
        });

        return live;
    });

    if (session === undefined) {
        throw new HttpError(401, "Invalid refresh token");
    }

    return {
        accessToken: await signAccessToken(session.userId, token.sessionId),
        refreshToken: nextRefreshToken,
        refreshTokenExpiresAt: session.expiresAt,
    };
}

export async function revokeSession(refreshToken: string): Promise<void> {
    const tokenHash = hashToken(refreshToken);

    const token = await prisma.refreshToken.findUnique({
        where: { tokenHash },
        select: { sessionId: true },
    });

    if (!token) {
        return;
    }

    await prisma.session.updateMany({
        where: { id: token.sessionId, revokedAt: null },
        data: { revokedAt: new Date() },
    });
}

export type ResetPasswordInput = {
    token: string;
    password: string;
};

export async function requestPasswordReset(email: string): Promise<void> {
    const normalised = normalizeEmail(email);
    const user = await prisma.user.findUnique({
        where: { email: normalised },
        select: { id: true, email: true },
    });

    // same response either way, so this cannot be used to discover accounts
    if (user === null) {
        return;
    }

    const token = randomToken();
    const created = await prisma.$transaction(async (tx) => {
        // one request at a time, or a burst sends one email each
        await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${user.id} FOR UPDATE`;
        const recent = await tx.passwordResetToken.findFirst({
            where: {
                userId: user.id,
                createdAt: { gt: new Date(Date.now() - RESET_COOLDOWN_MS) },
            },
            select: { id: true },
        });

        if (recent !== null) {
            return null;
        }

        return tx.passwordResetToken.create({
            data: {
                userId: user.id,
                tokenHash: hashToken(token),
                expiresAt: new Date(Date.now() + RESET_TTL_MS),
            },
            select: { id: true, createdAt: true },
        });
    });

    if (created === null) {
        return;
    }

    try {
        await sendMail({
            to: user.email,
            subject: "Reset your Visor password",
            text: [
                "We received a request to reset your Visor password.",
                "",
                `Reset your password: ${config.APP_URL}/reset-password?token=${token}`,
                "",
                "The link expires in 1 hour. If you didn't ask for this, ignore this email.",
            ].join("\n"),
        });
    } catch (error) {
        await prisma.passwordResetToken.delete({ where: { id: created.id } });
        throw error;
    }

    await prisma.passwordResetToken.deleteMany({
        where: { userId: user.id, usedAt: null, createdAt: { lt: created.createdAt } },
    });
}

export async function resetPassword(input: ResetPasswordInput): Promise<void> {
    const tokenHash = hashToken(input.token);
    const now = new Date();

    const reset = await prisma.passwordResetToken.findUnique({
        where: { tokenHash },
        select: { id: true, userId: true, usedAt: true, expiresAt: true },
    });

    if (reset === null || reset.usedAt !== null || reset.expiresAt <= now) {
        throw new HttpError(400, "Invalid or expired reset link");
    }

    // hashed before the transaction, so argon2 never holds a db connection
    // same argon2 helper registerUser uses
    const passwordHash = await hash(input.password);

    await prisma.$transaction(async (tx) => {
        // only the first caller can spend the link
        const spent = await tx.passwordResetToken.updateMany({
            where: { id: reset.id, usedAt: null },
            data: { usedAt: now },
        });
        if (spent.count !== 1) {
            throw new HttpError(400, "Invalid or expired reset link");
        }

        await tx.user.update({
            where: { id: reset.userId },
            data: { passwordHash },
        });
        await tx.session.updateMany({
            where: { userId: reset.userId, revokedAt: null },
            data: { revokedAt: now },
        });
    });
}
