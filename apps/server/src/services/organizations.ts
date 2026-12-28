import { prisma } from "../db.ts";
import { HttpError } from "../errors.ts";
import type { Role } from "../generated/prisma/client.ts";
import { canSendMail, config } from "../config.ts";
import { logger } from "../logger.ts";
import { requireMembership } from "./access.ts";
import { isPrismaError, normalizeEmail, throwIfNotFound } from "./helpers.ts";
import { sendMail } from "./mailer.ts";
import { clearOrganizations } from "./projects.ts";
import { inviteRateLimiter } from "./rate-limit.ts";
import { hashToken, randomToken } from "./tokens.ts";
import { inSerializableTransaction } from "./transactions.ts";

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const inviteSelect = {
    id: true,
    email: true,
    role: true,
    expiresAt: true,
    acceptedAt: true,
    createdAt: true,
} as const;

export type OrganizationSummary = {
    id: string;
    name: string;
    role: Role;
    createdAt: Date;
};

export type OrganizationMember = {
    userId: string;
    email: string;
    name: string;
    role: Role;
    createdAt: Date;
};

export type OrganizationInvite = {
    id: string;
    email: string;
    role: Role;
    expiresAt: Date;
    acceptedAt: Date | null;
    createdAt: Date;
};

export type CreateOrganizationInput = {
    name: string;
};

export type UpdateOrganizationInput = {
    name: string;
};

export type CreateInviteInput = {
    email: string;
    role: Role;
};

export async function createOrganization(
    actorUserId: string,
    input: CreateOrganizationInput,
): Promise<OrganizationSummary> {
    try {
        const organization = await prisma.organization.create({
            data: {
                name: input.name,
                memberships: {
                    create: { userId: actorUserId, role: "ADMIN" },
                },
            },
            select: { id: true, name: true, createdAt: true },
        });

        return { ...organization, role: "ADMIN" };
    } catch (error) {
        // the account was deleted, but its access token hasn't run out
        if (isPrismaError(error, "P2003")) throw new HttpError(401, "Invalid request!");
        throw error;
    }
}

export async function listOrganizations(actorUserId: string): Promise<OrganizationSummary[]> {
    const memberships = await prisma.membership.findMany({
        where: { userId: actorUserId },
        include: { organization: true },
    });

    return memberships.map((membership) => ({
        id: membership.organization.id,
        name: membership.organization.name,
        role: membership.role,
        createdAt: membership.organization.createdAt,
    }));
}

// any member can read one org they belong to
export async function getOrganization(
    actorUserId: string,
    organizationId: string,
): Promise<OrganizationSummary> {
    const membership = await prisma.membership.findUnique({
        where: { userId_organizationId: { userId: actorUserId, organizationId } },
        select: {
            role: true,
            organization: { select: { id: true, name: true, createdAt: true } },
        },
    });

    if (membership === null) {
        throw new HttpError(404, "Organization not found");
    }

    return { ...membership.organization, role: membership.role };
}

// admin renames the org
export async function updateOrganization(
    actorUserId: string,
    organizationId: string,
    input: UpdateOrganizationInput,
): Promise<OrganizationSummary> {
    const role = await requireMembership(actorUserId, organizationId, "ADMIN");
    try {
        const organization = await prisma.organization.update({
            where: { id: organizationId },
            data: { name: input.name },
            select: { id: true, name: true, createdAt: true },
        });

        return { ...organization, role };
    } catch (error) {
        throwIfNotFound(error, "Organization not found");
    }
}

// admin deletes the org; memberships, projects, keys, and invites cascade
export async function deleteOrganization(
    actorUserId: string,
    organizationId: string,
): Promise<void> {
    await requireMembership(actorUserId, organizationId, "ADMIN");
    await clearOrganizations([organizationId]);

    try {
        await prisma.organization.delete({ where: { id: organizationId } });
    } catch (error) {
        throwIfNotFound(error, "Organization not found");
    }
}

export async function listMembers(
    actorUserId: string,
    organizationId: string,
): Promise<OrganizationMember[]> {
    await requireMembership(actorUserId, organizationId, "VIEWER");

    const memberships = await prisma.membership.findMany({
        where: { organizationId },
        select: {
            userId: true,
            role: true,
            createdAt: true,
            user: { select: { email: true, name: true } },
        },
        orderBy: { createdAt: "asc" },
    });

    return memberships.map((membership) => ({
        userId: membership.userId,
        email: membership.user.email,
        name: membership.user.name,
        role: membership.role,
        createdAt: membership.createdAt,
    }));
}

async function ensureNotLastAdmin(
    tx: { membership: typeof prisma.membership },
    organizationId: string,
    message: string,
): Promise<void> {
    const admins = await tx.membership.count({
        where: { organizationId, role: "ADMIN" },
    });

    if (admins <= 1) {
        throw new HttpError(409, message);
    }
}

export async function updateMemberRole(
    actorUserId: string,
    organizationId: string,
    memberUserId: string,
    role: Role,
): Promise<OrganizationMember> {
    await requireMembership(actorUserId, organizationId, "ADMIN");

    return inSerializableTransaction(async (tx) => {
        const membership = await tx.membership.findUnique({
            where: { userId_organizationId: { userId: memberUserId, organizationId } },
            select: { role: true },
        });

        if (membership === null) {
            throw new HttpError(404, "Member not found");
        }

        if (membership.role === "ADMIN" && role !== "ADMIN") {
            await ensureNotLastAdmin(tx, organizationId, "The last admin cannot be demoted");
        }

        const updated = await tx.membership.update({
            where: { userId_organizationId: { userId: memberUserId, organizationId } },
            data: { role },
            select: {
                userId: true,
                role: true,
                createdAt: true,
                user: { select: { email: true, name: true } },
            },
        });

        return {
            userId: updated.userId,
            email: updated.user.email,
            name: updated.user.name,
            role: updated.role,
            createdAt: updated.createdAt,
        };
    });
}

export async function removeMember(
    actorUserId: string,
    organizationId: string,
    memberUserId: string,
): Promise<void> {
    // leaving needs no rank, removing someone else does
    const minimum: Role = memberUserId === actorUserId ? "VIEWER" : "ADMIN";
    await requireMembership(actorUserId, organizationId, minimum);

    await inSerializableTransaction(async (tx) => {
        const membership = await tx.membership.findUnique({
            where: { userId_organizationId: { userId: memberUserId, organizationId } },
            select: { role: true },
        });

        if (membership === null) {
            throw new HttpError(404, "Member not found");
        }

        if (membership.role === "ADMIN") {
            await ensureNotLastAdmin(tx, organizationId, "The last admin cannot be removed");
        }

        await tx.membership.delete({
            where: { userId_organizationId: { userId: memberUserId, organizationId } },
        });
    });
}

export async function createInvite(
    actorUserId: string,
    organizationId: string,
    input: CreateInviteInput,
): Promise<OrganizationInvite> {
    await requireMembership(actorUserId, organizationId, "ADMIN");

    if (!canSendMail) {
        throw new HttpError(409, "This server can't send email, so it can't invite anyone");
    }

    // same normalisation as register, so lookups match
    const email = normalizeEmail(input.email);

    // only this org, the user can be in others
    const existingMember = await prisma.membership.findFirst({
        where: { organizationId, user: { email } },
        select: { userId: true },
    });

    if (existingMember !== null) {
        throw new HttpError(409, "Already a member");
    }

    inviteRateLimiter.consume(actorUserId, 1);

    // raw token only goes in the mail, db keeps the hash
    const token = randomToken();

    const [, { organization, ...invite }] = await prisma.$transaction([
        // re-inviting replaces the pending one, old link stops working
        prisma.invite.deleteMany({
            where: { organizationId, email, acceptedAt: null },
        }),
        prisma.invite.create({
            data: {
                organizationId,
                email,
                role: input.role,
                tokenHash: hashToken(token),
                invitedById: actorUserId,
                expiresAt: new Date(Date.now() + INVITE_TTL_MS),
            },
            // never return tokenHash
            select: { ...inviteSelect, organization: { select: { name: true } } },
        }),
    ]);

    try {
        await sendMail({
            to: email,
            subject: `You're invited to ${organization.name} on Visor`,
            text: [
                `You've been invited to join ${organization.name} on Visor as ${invite.role.toLowerCase()}.`,
                "",
                `Accept the invite: ${config.APP_URL}/invites/accept?token=${token}`,
                "",
                "The link expires in 7 days. If you weren't expecting this, ignore this email.",
            ].join("\n"),
        });
    } catch (error) {
        // no mail, no invite, nobody holds a link to it
        await prisma.invite.delete({ where: { id: invite.id } });
        logger.error({ err: error }, "invite email failed");
        throw new HttpError(502, "The invite email couldn't be sent. Check the mail settings");
    }

    return invite;
}

export async function listInvites(
    actorUserId: string,
    organizationId: string,
): Promise<OrganizationInvite[]> {
    await requireMembership(actorUserId, organizationId, "ADMIN");

    return prisma.invite.findMany({
        where: { organizationId, acceptedAt: null },
        select: inviteSelect,
        orderBy: { createdAt: "desc" },
    });
}

export async function revokeInvite(
    actorUserId: string,
    organizationId: string,
    inviteId: string,
): Promise<void> {
    await requireMembership(actorUserId, organizationId, "ADMIN");

    const result = await prisma.invite.deleteMany({
        where: { id: inviteId, organizationId, acceptedAt: null },
    });

    if (result.count !== 1) {
        throw new HttpError(404, "Invite not found");
    }
}

export async function acceptInvite(
    actorUserId: string,
    token: string,
): Promise<OrganizationSummary> {
    const tokenHash = hashToken(token);
    const now = new Date();

    return inSerializableTransaction(async (tx) => {
        const invite = await tx.invite.findUnique({
            where: { tokenHash },
            include: { organization: { select: { id: true, name: true, createdAt: true } } },
        });

        if (invite === null || invite.acceptedAt !== null || invite.expiresAt <= now) {
            throw new HttpError(400, "Invalid or expired invite");
        }

        const user = await tx.user.findUnique({
            where: { id: actorUserId },
            select: { email: true },
        });

        if (user === null) {
            throw new HttpError(404, "User not found");
        }

        if (normalizeEmail(user.email) !== normalizeEmail(invite.email)) {
            throw new HttpError(403, "Invite email does not match your account");
        }

        const existingMembership = await tx.membership.findUnique({
            where: {
                userId_organizationId: {
                    userId: actorUserId,
                    organizationId: invite.organizationId,
                },
            },
            select: { role: true },
        });

        if (existingMembership !== null) {
            throw new HttpError(409, "Already a member");
        }

        const accepted = await tx.invite.updateMany({
            where: {
                id: invite.id,
                acceptedAt: null,
                expiresAt: { gt: now },
            },
            data: { acceptedAt: now },
        });

        if (accepted.count !== 1) {
            throw new HttpError(400, "Invalid or expired invite");
        }

        await tx.membership.create({
            data: {
                userId: actorUserId,
                organizationId: invite.organizationId,
                role: invite.role,
            },
        });

        return { ...invite.organization, role: invite.role };
    });
}
