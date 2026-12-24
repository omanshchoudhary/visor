import { config } from "../config.ts";
import { prisma } from "../db.ts";
import { HttpError } from "../errors.ts";
import type { Issue } from "../generated/prisma/client.ts";
import { requireMembership } from "./access.ts";
import { deployBehind, type DeployMark } from "./deploys.ts";
import type { StackFrame } from "./issues.ts";
import { PLANS, authorize, windowFor, type Range } from "./metrics.ts";
import { requireProject } from "./projects.ts";

const LIST_LIMIT = 100;
const RECENT_LIMIT = 20;
const TREND_POINTS = 24;

export type IssueState = "open" | "resolved";

export type IssueSummary = {
    id: string;
    type: string;
    message: string;
    culprit: string;
    status: IssueState;
    regressed: boolean;
    totalCount: number;
    firstSeenAt: Date;
    lastSeenAt: Date;
    resolvedAt: Date | null;
    regressedAt: Date | null;
};

export type IssueListItem = IssueSummary & {
    rangeCount: number;
};

export type IssueListRow = IssueListItem & {
    trend: number[];
};

export type IssueList = {
    openCount: number;
    resolvedCount: number;
    keptDays: number;
    issues: IssueListRow[];
};

type Occurrence = {
    id: string;
    method: string;
    route: string;
    startedAt: Date;
};

export type IssueDetail = IssueListItem & {
    firstDeploy: DeployMark | null;
    keptDays: number;
    series: { t: string; count: number }[];
    routes: { method: string; route: string; count: number }[];
    latest: (Occurrence & { message: string; stack: StackFrame[] }) | null;
    recent: Occurrence[];
};

function summaryOf(issue: Issue): IssueSummary {
    const open = issue.status === "OPEN";

    return {
        id: issue.id,
        type: issue.type,
        message: issue.message,
        culprit: issue.culprit,
        status: open ? "open" : "resolved",
        regressed: open && issue.regressedAt !== null,
        totalCount: issue.count,
        firstSeenAt: issue.firstSeenAt,
        lastSeenAt: issue.lastSeenAt,
        resolvedAt: issue.resolvedAt,
        regressedAt: issue.regressedAt,
    };
}

async function requireIssue(projectId: string, issueId: string): Promise<Issue> {
    const issue = await prisma.issue.findFirst({ where: { id: issueId, projectId } });

    if (issue === null) {
        throw new HttpError(404, "Issue not found");
    }

    return issue;
}

async function trendsFor(
    issueIds: string[],
    range: Range,
    now: Date,
): Promise<Map<string, number[]>> {
    const { from, to } = windowFor(range, now);
    const stepMs = PLANS[range].lengthMs / TREND_POINTS;
    const rows = await prisma.$queryRaw<{ issueId: string; point: number; count: number }[]>`
        SELECT
            "issueId",
            least(
                floor(extract(epoch from "startedAt" - ${from}::timestamptz) * 1000 / ${stepMs}::numeric),
                ${TREND_POINTS - 1}::numeric
            )::int AS "point",
            count(*)::int AS "count"
        FROM "ErrorEvent"
        WHERE "issueId" = ANY(${issueIds}) AND "startedAt" >= ${from} AND "startedAt" <= ${to}
        GROUP BY 1, 2
    `;
    const trends = new Map(
        issueIds.map((id) => [id, new Array<number>(TREND_POINTS).fill(0)] as const),
    );

    for (const row of rows) {
        const trend = trends.get(row.issueId);
        if (trend !== undefined) trend[row.point] = row.count;
    }

    return trends;
}

export async function listIssues(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    status: IssueState,
    range: Range,
    now = new Date(),
): Promise<IssueList> {
    await authorize(actorUserId, organizationId, projectId);

    return readIssues(projectId, status, range, now);
}

export async function readIssues(
    projectId: string,
    status: IssueState,
    range: Range,
    now = new Date(),
): Promise<IssueList> {
    const { from, to } = windowFor(range, now);
    const [counts, rows] = await Promise.all([
        prisma.issue.groupBy({ by: ["status"], where: { projectId }, _count: true }),
        prisma.$queryRaw<(Issue & { rangeCount: number })[]>`
            SELECT "Issue".*, coalesce("seen"."count", 0)::int AS "rangeCount"
            FROM "Issue"
            LEFT JOIN (
                SELECT "issueId", count(*) AS "count"
                FROM "ErrorEvent"
                WHERE "projectId" = ${projectId}
                    AND "startedAt" >= ${from}
                    AND "startedAt" <= ${to}
                GROUP BY "issueId"
            ) AS "seen" ON "seen"."issueId" = "Issue"."id"
            WHERE "Issue"."projectId" = ${projectId}
                AND "Issue"."status" = ${status === "open" ? "OPEN" : "RESOLVED"}::"IssueStatus"
            ORDER BY "rangeCount" DESC, "Issue"."lastSeenAt" DESC, "Issue"."id"
            LIMIT ${LIST_LIMIT}
        `,
    ]);
    const trends = await trendsFor(
        rows.map((row) => row.id),
        range,
        now,
    );
    const countOf = (name: Issue["status"]) =>
        counts.find((entry) => entry.status === name)?._count ?? 0;

    return {
        openCount: countOf("OPEN"),
        resolvedCount: countOf("RESOLVED"),
        keptDays: config.RETENTION_EVENTS_DAYS,
        issues: rows.map((row) => ({
            ...summaryOf(row),
            rangeCount: row.rangeCount,
            trend: trends.get(row.id) ?? [],
        })),
    };
}

async function occurrenceSeries(
    issueId: string,
    range: Range,
    now: Date,
): Promise<IssueDetail["series"]> {
    const { bucketMs } = PLANS[range];
    const { from, to } = windowFor(range, now);
    const rows = await prisma.$queryRaw<{ bucket: bigint; count: number }[]>`
        SELECT
            (floor(extract(epoch from "startedAt") * 1000 / ${bucketMs}::numeric) * ${bucketMs}::numeric)::bigint AS "bucket",
            count(*)::int AS "count"
        FROM "ErrorEvent"
        WHERE "issueId" = ${issueId} AND "startedAt" >= ${from} AND "startedAt" <= ${to}
        GROUP BY 1
    `;
    const counts = new Map(rows.map((row) => [Number(row.bucket), row.count]));
    const points: IssueDetail["series"] = [];
    const first = Math.floor(from.getTime() / bucketMs) * bucketMs;

    for (let at = first; at <= to.getTime(); at += bucketMs) {
        points.push({ t: new Date(at).toISOString(), count: counts.get(at) ?? 0 });
    }

    return points;
}

export async function getIssue(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    issueId: string,
    range: Range,
    now = new Date(),
): Promise<IssueDetail> {
    await authorize(actorUserId, organizationId, projectId);

    return readIssue(projectId, issueId, range, now);
}

export async function readIssue(
    projectId: string,
    issueId: string,
    range: Range,
    now = new Date(),
): Promise<IssueDetail> {
    const issue = await requireIssue(projectId, issueId);
    const { from, to } = windowFor(range, now);
    const [firstDeploy, series, routes, recent, latest] = await Promise.all([
        deployBehind(projectId, issue.firstSeenAt),
        occurrenceSeries(issueId, range, now),
        prisma.$queryRaw<IssueDetail["routes"]>`
            SELECT "method", "route", count(*)::int AS "count"
            FROM "ErrorEvent"
            WHERE "issueId" = ${issueId} AND "startedAt" >= ${from} AND "startedAt" <= ${to}
            GROUP BY "method", "route"
            ORDER BY "count" DESC, "route", "method"
        `,
        prisma.errorEvent.findMany({
            where: { issueId },
            orderBy: [{ startedAt: "desc" }, { id: "asc" }],
            take: RECENT_LIMIT,
            select: { id: true, method: true, route: true, startedAt: true },
        }),
        prisma.errorEvent.findFirst({
            where: { issueId },
            orderBy: [{ startedAt: "desc" }, { id: "asc" }],
            select: {
                id: true,
                method: true,
                route: true,
                message: true,
                stack: true,
                startedAt: true,
            },
        }),
    ]);

    return {
        ...summaryOf(issue),
        firstDeploy,
        rangeCount: routes.reduce((sum, entry) => sum + entry.count, 0),
        keptDays: config.RETENTION_EVENTS_DAYS,
        series,
        routes,
        latest: latest === null ? null : { ...latest, stack: latest.stack as StackFrame[] },
        recent,
    };
}

export async function setIssueStatus(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    issueId: string,
    status: IssueState,
    now = new Date(),
): Promise<IssueSummary> {
    await requireMembership(actorUserId, organizationId, "MEMBER");
    await requireProject(organizationId, projectId);

    if (status === "resolved") {
        await prisma.issue.updateMany({
            where: { id: issueId, projectId, status: "OPEN" },
            data: { status: "RESOLVED", resolvedAt: now, regressedAt: null },
        });
    } else {
        await prisma.issue.updateMany({
            where: { id: issueId, projectId, status: "RESOLVED" },
            data: { status: "OPEN", resolvedAt: null },
        });
    }

    return summaryOf(await requireIssue(projectId, issueId));
}
