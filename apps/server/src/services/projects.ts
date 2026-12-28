import { prisma } from "../db.ts";
import { HttpError } from "../errors.ts";
import type { Prisma } from "../generated/prisma/client.ts";
import { requireMembership } from "./access.ts";
import { DEFAULT_RULES } from "./alert-state.ts";
import { isPrismaError, throwIfConflict, throwIfNotFound } from "./helpers.ts";

export type ProjectSummary = {
    id: string;
    name: string;
    organizationId: string;
    createdAt: Date;
};

export type CreateProjectInput = {
    name: string;
};

export type UpdateProjectInput = {
    name: string;
};

const projectFields = {
    id: true,
    name: true,
    organizationId: true,
    createdAt: true,
} as const;

// scoped on both ids so a project id from another org reads as missing
export async function requireProject(
    organizationId: string,
    projectId: string,
): Promise<ProjectSummary> {
    const project = await prisma.project.findFirst({
        where: { id: projectId, organizationId },
        select: projectFields,
    });

    if (project === null) {
        throw new HttpError(404, "Project not found");
    }

    return project;
}

function asTakenName(error: unknown): never {
    throwIfConflict(error, "Project name already taken");
}

export async function createProject(
    actorUserId: string,
    organizationId: string,
    input: CreateProjectInput,
): Promise<ProjectSummary> {
    await requireMembership(actorUserId, organizationId, "MEMBER");

    try {
        return await prisma.project.create({
            data: {
                name: input.name,
                organizationId,
                alertRules: { create: DEFAULT_RULES },
            },
            select: projectFields,
        });
    } catch (error) {
        asTakenName(error);
    }
}

export async function listProjects(
    actorUserId: string,
    organizationId: string,
): Promise<ProjectSummary[]> {
    await requireMembership(actorUserId, organizationId, "VIEWER");

    return prisma.project.findMany({
        where: { organizationId },
        select: projectFields,
        orderBy: { createdAt: "asc" },
    });
}

export async function getProject(
    actorUserId: string,
    organizationId: string,
    projectId: string,
): Promise<ProjectSummary> {
    await requireMembership(actorUserId, organizationId, "VIEWER");

    return requireProject(organizationId, projectId);
}

export type ProjectActivity = {
    lastEvent: {
        route: string;
        method: string;
        statusCode: number;
        startedAt: Date;
    } | null;
    hasHistory: boolean;
};

async function hasRollups(projectId: string): Promise<boolean> {
    const query = { where: { projectId }, select: { projectId: true } };
    const found = await Promise.all([
        prisma.routeMinute.findFirst(query),
        prisma.routeHour.findFirst(query),
        prisma.routeDay.findFirst(query),
    ]);

    return found.some((row) => row !== null);
}

// no history until the sdk delivers its first event, which is what the setup screen waits for
export async function getProjectActivity(
    actorUserId: string,
    organizationId: string,
    projectId: string,
): Promise<ProjectActivity> {
    await requireMembership(actorUserId, organizationId, "VIEWER");
    await requireProject(organizationId, projectId);

    const lastEvent = await prisma.event.findFirst({
        where: { projectId },
        orderBy: { startedAt: "desc" },
        select: { route: true, method: true, statusCode: true, startedAt: true },
    });

    return { lastEvent, hasHistory: lastEvent !== null || (await hasRollups(projectId)) };
}

export async function updateProject(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    input: UpdateProjectInput,
): Promise<ProjectSummary> {
    await requireMembership(actorUserId, organizationId, "MEMBER");
    await requireProject(organizationId, projectId);

    try {
        return await prisma.project.update({
            where: { id: projectId },
            data: { name: input.name },
            select: projectFields,
        });
    } catch (error) {
        if (isPrismaError(error, "P2002")) asTakenName(error);
        throwIfNotFound(error, "Project not found");
    }
}

// ingest waits while the project row is being deleted, so keys and big tables go first
async function clearProjects(where: Prisma.ProjectWhereInput): Promise<void> {
    const projects = await prisma.project.findMany({ where, select: { id: true } });
    const projectId = { in: projects.map((project) => project.id) };

    await prisma.apiKey.updateMany({
        where: { projectId, revokedAt: null },
        data: { revokedAt: new Date() },
    });

    await prisma.event.deleteMany({ where: { projectId } });
    await prisma.errorEvent.deleteMany({ where: { projectId } });
    await prisma.routeMinute.deleteMany({ where: { projectId } });
    await prisma.routeHour.deleteMany({ where: { projectId } });
    await prisma.routeDay.deleteMany({ where: { projectId } });
}

export async function clearOrganizations(organizationIds: string[]): Promise<void> {
    await clearProjects({ organizationId: { in: organizationIds } });
}

export async function deleteProject(
    actorUserId: string,
    organizationId: string,
    projectId: string,
): Promise<void> {
    await requireMembership(actorUserId, organizationId, "ADMIN");
    await requireProject(organizationId, projectId);

    await clearProjects({ id: projectId });

    try {
        await prisma.project.delete({ where: { id: projectId } });
    } catch (error) {
        throwIfNotFound(error, "Project not found");
    }
}
