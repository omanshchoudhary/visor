import type { RequestHandler } from "express";
import { z } from "zod";

import { canSendMail } from "../config.ts";
import { REFRESH_COOKIE_NAME, refreshCookieOptions } from "../cookies.ts";
import { HttpError } from "../errors.ts";
import { visitorAddress, visitorNetwork } from "../http.ts";
import { logger } from "../logger.ts";
import {
    registerUser,
    requestPasswordReset,
    resetPassword as resetUserPassword,
    revokeSession,
    rotateRefreshToken,
    startSession,
    verifyCredentials,
} from "../services/auth.ts";
import { emailSchema, nameSchema } from "../validation.ts";

const registerSchema = z.object({
    email: emailSchema,
    name: nameSchema,
    password: z.string().min(8),
    inviteToken: z.string().min(1).optional(),
});

const loginSchema = z.object({
    email: emailSchema,
    password: z.string().min(1),
});

const forgotPasswordSchema = z.object({
    email: emailSchema,
});

const resetPasswordSchema = z.object({
    token: z.string().min(1),
    password: z.string().min(8),
});

const refreshCookieSchema = z.object({
    refreshToken: z.string().min(1),
});

export const register: RequestHandler = async (req, res) => {
    const body = registerSchema.parse(req.body);
    const user = await registerUser(body);
    res.status(201).json(user);
};

export const login: RequestHandler = async (req, res) => {
    const body = loginSchema.parse(req.body);
    const { user, passwordHash } = await verifyCredentials(
        body,
        visitorNetwork(visitorAddress(req)),
    );
    const tokens = await startSession(user.id, passwordHash);
    res.cookie(REFRESH_COOKIE_NAME, tokens.refreshToken, {
        ...refreshCookieOptions,
        expires: tokens.refreshTokenExpiresAt,
    });
    res.status(200).json({ user, accessToken: tokens.accessToken });
};

export const refresh: RequestHandler = async (req, res) => {
    const cookies = refreshCookieSchema.safeParse(req.cookies);
    if (!cookies.success) {
        throw new HttpError(401, "Invalid refresh token");
    }

    const tokens = await rotateRefreshToken(cookies.data.refreshToken);
    res.cookie(REFRESH_COOKIE_NAME, tokens.refreshToken, {
        ...refreshCookieOptions,
        expires: tokens.refreshTokenExpiresAt,
    });
    res.status(200).json({ accessToken: tokens.accessToken });
};

export const logout: RequestHandler = async (req, res) => {
    const cookies = refreshCookieSchema.safeParse(req.cookies);
    if (cookies.success) {
        await revokeSession(cookies.data.refreshToken);
    }

    res.clearCookie(REFRESH_COOKIE_NAME, refreshCookieOptions);
    res.status(204).send();
};

export const forgotPassword: RequestHandler = (req, res) => {
    const body = forgotPasswordSchema.parse(req.body);
    if (!canSendMail) {
        throw new HttpError(409, "This server can't send email, so it can't reset passwords");
    }

    // answer before any work, so timing and mail errors look the same for every email
    res.status(202).send();
    requestPasswordReset(body.email).catch((error: unknown) => {
        logger.error({ err: error }, "password reset mail failed");
    });
};

export const resetPassword: RequestHandler = async (req, res) => {
    const body = resetPasswordSchema.parse(req.body);
    await resetUserPassword(body);
    res.status(204).send();
};
