import { prisma } from "../db.ts";
import { HttpError } from "../errors.ts";
import type { Deploy } from "../generated/prisma/client.ts";
import { authenticateApiKey, requireMembership } from "./access.ts";
import { judge, type DeployProblem, type DeployVerdict } from "./deploy-verdict.ts";
import { summariesByWindow, windowFor, type Range, type Summary } from "./metrics.ts";
import { requireProject } from "./projects.ts";
import { deployRateLimiter } from "./rate-limit.ts";
import { floorToMinute } from "./rollup.ts";

const MINUTE_MS = 60_000;
const SIDE_MS = 30 * MINUTE_MS;
const LIST_LIMIT = 30;
const MARKS_LIMIT = 200;
// a deploy is often reported a moment after its version went live
const REPORT_DELAY_MS = MINUTE_MS;
// old and new versions both answer while one replaces the other
const OVERLAP_MS = 2 * MINUTE_MS;

export type DeployMark = {
    version: string;
    url: string | null;
    deployedAt: Date;
};

export type DeployInput = {
    version: string;
    url?: string;
};

export type DeployReport = DeployMark & {
    id: string;
    before: Summary | null;
    after: Summary | null;
    verdict: DeployVerdict;
    problems: DeployProblem[];
    comparedUntil: Date | null; // set while the time after the deploy is still filling up
};

const markFields = { version: true, url: true, deployedAt: true } as const;

export async function recordDeploy(
    key: string,
    input: DeployInput,
    now = new Date(),
): Promise<{ deploy: DeployMark; created: boolean }> {
    const { apiKeyId, projectId } = await authenticateApiKey(key, "INGEST");
    deployRateLimiter.consume(apiKeyId, 1);

    return prisma.$transaction(async (tx) => {
        // one at a time per project, without blocking ingest
        const locked = await tx.$executeRaw`
            SELECT 1 FROM "Project" WHERE "id" = ${projectId} FOR NO KEY UPDATE`;
        if (locked === 0) throw new HttpError(401, "Invalid api key");

        const latest = await tx.deploy.findFirst({
            where: { projectId },
            orderBy: { deployedAt: "desc" },
            select: markFields,
        });
        // a restart, a retry or a second instance of the version already running
        if (latest?.version === input.version) return { deploy: latest, created: false };

        const deploy = await tx.deploy.create({
            data: { projectId, version: input.version, url: input.url, deployedAt: now },
            select: markFields,
        });

        return { deploy, created: true };
    });
}

export async function deployBehind(projectId: string, seenAt: Date): Promise<DeployMark | null> {
    return prisma.deploy.findFirst({
        where: {
            projectId,
            deployedAt: { lte: new Date(seenAt.getTime() + REPORT_DELAY_MS) },
        },
        orderBy: { deployedAt: "desc" },
        select: markFields,
    });
}

export async function listDeployMarks(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    range: Range,
    now = new Date(),
): Promise<DeployMark[]> {
    await requireMembership(actorUserId, organizationId, "VIEWER");
    await requireProject(organizationId, projectId);

    return prisma.deploy.findMany({
        where: { projectId, deployedAt: { gte: windowFor(range, now).from } },
        orderBy: { deployedAt: "desc" },
        take: MARKS_LIMIT,
        select: markFields,
    });
}

// cut short by the deploys around it, so one version is never compared with a mix of two
export function sidesOf(
    deployedAt: Date,
    previousAt: Date | undefined,
    nextAt: Date | undefined,
): { before: { from: Date; to: Date }; after: { from: Date; to: Date } } {
    const minute = floorToMinute(deployedAt).getTime();
    const beforeTo = minute - REPORT_DELAY_MS;
    const afterFrom = minute + OVERLAP_MS;
    const previousSettled =
        previousAt === undefined ? 0 : floorToMinute(previousAt).getTime() + OVERLAP_MS;
    const nextStarts =
        nextAt === undefined ? Infinity : floorToMinute(nextAt).getTime() - REPORT_DELAY_MS;

    return {
        before: {
            from: new Date(Math.max(beforeTo - SIDE_MS, previousSettled)),
            to: new Date(beforeTo),
        },
        after: {
            from: new Date(afterFrom),
            to: new Date(Math.min(afterFrom + SIDE_MS, nextStarts)),
        },
    };
}

export async function listDeploys(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    now = new Date(),
): Promise<DeployReport[]> {
    await requireMembership(actorUserId, organizationId, "VIEWER");
    await requireProject(organizationId, projectId);

    return readDeploys(projectId, now);
}

export async function readDeploys(projectId: string, now = new Date()): Promise<DeployReport[]> {
    // one more than shown, because the last one shown is cut short by the one before it
    const deploys: Deploy[] = await prisma.deploy.findMany({
        where: { projectId },
        orderBy: { deployedAt: "desc" },
        take: LIST_LIMIT + 1,
    });
    const shown = deploys.slice(0, LIST_LIMIT).map((deploy, index) => ({
        deploy,
        sides: sidesOf(
            deploy.deployedAt,
            deploys[index + 1]?.deployedAt,
            deploys[index - 1]?.deployedAt,
        ),
    }));
    const summaries = await summariesByWindow(
        projectId,
        shown.flatMap(({ deploy, sides }) => [
            { key: `before ${deploy.id}`, ...sides.before },
            { key: `after ${deploy.id}`, ...sides.after },
        ]),
    );

    return shown.map(({ deploy, sides }) => {
        const before = summaries.get(`before ${deploy.id}`);
        const after = summaries.get(`after ${deploy.id}`);

        return {
            id: deploy.id,
            version: deploy.version,
            url: deploy.url,
            deployedAt: deploy.deployedAt,
            before: before ?? null,
            after: after ?? null,
            ...judge(before, after),
            comparedUntil: sides.after.to > now ? sides.after.to : null,
        };
    });
}
