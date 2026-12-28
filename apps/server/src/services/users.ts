import { hash, verify } from "@node-rs/argon2";

import { prisma } from "../db.ts";
import { HttpError } from "../errors.ts";
import type { Prisma } from "../generated/prisma/client.ts";
import { isPrismaError, throwIfNotFound } from "./helpers.ts";
import { clearOrganizations } from "./projects.ts";
import { inSerializableTransaction } from "./transactions.ts";

export type UserProfile = {
    id: string;
    email: string;
    name: string;
    createdAt: Date;
};

export type UpdateUserInput = {
    name: string;
};

export type ChangePasswordInput = {
    currentPassword: string;
    newPassword: string;
};

export async function getUserProfile(userId: string): Promise<UserProfile> {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, name: true, createdAt: true },
    });

    if (user === null) {
        throw new HttpError(404, "User not found");
    }

    return user;
}

export async function updateUserProfile(
    userId: string,
    input: UpdateUserInput,
): Promise<UserProfile> {
    try {
        return await prisma.user.update({
            where: { id: userId },
            data: { name: input.name },
            select: { id: true, email: true, name: true, createdAt: true },
        });
    } catch (error) {
        throwIfNotFound(error, "User not found");
    }
}

export async function changePassword(userId: string, input: ChangePasswordInput): Promise<void> {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { passwordHash: true },
    });

    if (user === null) {
        throw new HttpError(404, "User not found");
    }

    if (!(await verify(user.passwordHash, input.currentPassword))) {
        throw new HttpError(401, "Invalid password");
    }

    const passwordHash = await hash(input.newPassword);

    try {
        // a new password logs every device out, so both writes land together
        await prisma.$transaction([
            prisma.user.update({
                where: { id: userId, passwordHash: user.passwordHash },
                data: { passwordHash },
            }),
            prisma.session.updateMany({
                where: { userId, revokedAt: null },
                data: { revokedAt: new Date() },
            }),
        ]);
    } catch (error) {
        if (isPrismaError(error, "P2025")) {
            throw new HttpError(401, "Invalid password");
        }
        throw error;
    }
}

async function organizationsLeftBy(
    tx: Prisma.TransactionClient,
    userId: string,
): Promise<string[]> {
    const onlyAdminOf = await tx.organization.findMany({
        where: {
            memberships: {
                some: { userId, role: "ADMIN" },
                none: { userId: { not: userId }, role: "ADMIN" },
            },
        },
        select: { id: true },
    });
    const orgIds = onlyAdminOf.map((organization) => organization.id);
    const otherMember = await tx.membership.findFirst({
        where: { organizationId: { in: orgIds }, userId: { not: userId } },
        select: { organizationId: true },
    });

    if (otherMember !== null) {
        throw new HttpError(409, "Hand over or delete the organizations you administer first");
    }

    return orgIds;
}

export async function deleteUser(userId: string): Promise<void> {
    const orgIds = await inSerializableTransaction(async (tx) => {
        const leaving = await organizationsLeftBy(tx, userId);
        // nobody may join while the data goes
        await tx.invite.deleteMany({ where: { organizationId: { in: leaving } } });

        return leaving;
    });
    await clearOrganizations(orgIds);

    await inSerializableTransaction(async (tx) => {
        const leaving = await organizationsLeftBy(tx, userId);
        await tx.organization.deleteMany({ where: { id: { in: leaving } } });

        try {
            await tx.user.delete({ where: { id: userId } });
        } catch (error) {
            throwIfNotFound(error, "User not found");
        }
    });
}
