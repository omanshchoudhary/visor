import { randomUUID } from "node:crypto";

import { canSendMail } from "../config.ts";
import { prisma } from "../db.ts";
import type { AlertKind, AlertRule, Prisma } from "../generated/prisma/client.ts";
import {
    QUIET_AFTER_END_MS,
    QUIET_AFTER_ISSUES_MS,
    decide,
    readingOf,
    type RuleState,
} from "./alert-state.ts";
import type { AlertIssue } from "./alert-text.ts";
import { summariesByProject, type Summary } from "./metrics.ts";
import { floorToMinute } from "./rollup.ts";

const MINUTE_MS = 60_000;
const ISSUES_SHOWN = 5;
const MESSAGE_LENGTH = 200;

function after(now: Date, ms: number): Date {
    return new Date(now.getTime() + ms);
}

function notQuiet(now: Date) {
    return { OR: [{ quietUntil: null }, { quietUntil: { lte: now } }] };
}

async function queueStart(
    tx: Prisma.TransactionClient,
    projectId: string,
    alertId: string,
    now: Date,
): Promise<void> {
    const slack = await tx.slackConnection.count({ where: { projectId } });
    const emails = canSendMail
        ? await tx.alertEmail.findMany({
              where: {
                  projectId,
                  user: {
                      memberships: {
                          some: { organization: { projects: { some: { id: projectId } } } },
                      },
                  },
              },
              select: { userId: true },
          })
        : [];
    const message = { alertId, phase: "START" as const, nextAttemptAt: now };

    await tx.alertMessage.createMany({
        data: [
            ...(slack > 0 ? [{ ...message, channel: "SLACK" as const }] : []),
            ...emails.map(({ userId }) => ({ ...message, channel: "EMAIL" as const, userId })),
        ],
    });
}

// only those who heard it start hear it end
async function queueEnd(tx: Prisma.TransactionClient, alertId: string, now: Date): Promise<void> {
    const started = await tx.alertMessage.findMany({
        where: { alertId, phase: "START", status: { not: "FAILED" } },
        select: { channel: true, userId: true },
    });

    await tx.alertMessage.createMany({
        data: started.map((message) => ({
            ...message,
            alertId,
            phase: "END" as const,
            nextAttemptAt: now,
        })),
    });
}

async function startAlert(rule: AlertRule, value: number, now: Date): Promise<void> {
    const { projectId, kind, threshold, windowMinutes } = rule;
    const id = randomUUID();

    await prisma.$transaction(async (tx) => {
        // only the server that flips the rule goes on to write the alert
        const flipped = await tx.alertRule.updateMany({
            where: { projectId, kind, enabled: true, firingAlertId: null, ...notQuiet(now) },
            data: { firingAlertId: id },
        });
        if (flipped.count === 0) return;

        await tx.alert.create({
            data: { id, projectId, kind, startedAt: now, value, threshold, windowMinutes },
        });
        await queueStart(tx, projectId, id, now);
    });
}

async function endAlert(rule: AlertRule, alertId: string, now: Date): Promise<void> {
    const { projectId, kind } = rule;

    await prisma.$transaction(async (tx) => {
        const flipped = await tx.alertRule.updateMany({
            where: { projectId, kind, firingAlertId: alertId },
            data: { firingAlertId: null, quietUntil: after(now, QUIET_AFTER_END_MS) },
        });
        if (flipped.count === 0) return;

        await tx.alert.update({ where: { id: alertId }, data: { endedAt: now } });
        await queueEnd(tx, alertId, now);
    });
}

async function checkRule(rule: AlertRule, summary: Summary | undefined, now: Date): Promise<void> {
    if (summary === undefined || rule.threshold === null) return;

    const value = rule.kind === "ERROR_RATE" ? summary.errorRate : summary.p95;
    const reading = readingOf(value, rule.threshold, summary.requests);
    const state: RuleState = {
        firing: rule.firingAlertId !== null,
        quietUntil: rule.quietUntil,
    };
    const decision = decide(state, reading, now);

    if (decision === "start") await startAlert(rule, value, now);
    if (decision === "end" && rule.firingAlertId !== null) {
        await endAlert(rule, rule.firingAlertId, now);
    }
}

type ClaimedIssue = AlertIssue & { firstSeenAt: Date };

// locked in the order ingest locks them, so the two can't deadlock
async function claimIssues(
    tx: Prisma.TransactionClient,
    projectId: string,
    kind: AlertKind,
): Promise<ClaimedIssue[]> {
    return tx.$queryRaw<ClaimedIssue[]>`
        WITH "due" AS (
            SELECT "id"
            FROM "Issue"
            WHERE "projectId" = ${projectId} AND "alertDue" = ${kind}::"AlertKind"
            ORDER BY "fingerprint" COLLATE "C"
            FOR UPDATE
        )
        UPDATE "Issue"
        SET "alertDue" = NULL
        FROM "due"
        WHERE "Issue"."id" = "due"."id"
        RETURNING "Issue"."id", "type", "message", "culprit", "firstSeenAt"
    `;
}

async function alertIssues(projectId: string, kind: AlertKind, now: Date): Promise<void> {
    await prisma.$transaction(async (tx) => {
        const ready = await tx.alertRule.updateMany({
            where: { projectId, kind, enabled: true, ...notQuiet(now) },
            data: { quietUntil: after(now, QUIET_AFTER_ISSUES_MS) },
        });

        if (ready.count === 0) {
            const enabled = await tx.alertRule.count({ where: { projectId, kind, enabled: true } });
            // still quiet, so they wait and go out together
            if (enabled === 0) await claimIssues(tx, projectId, kind);
            return;
        }

        const claimed = await claimIssues(tx, projectId, kind);
        if (claimed.length === 0) return;

        const id = randomUUID();
        const issues: AlertIssue[] = claimed
            .sort((a, b) => a.firstSeenAt.getTime() - b.firstSeenAt.getTime())
            .slice(0, ISSUES_SHOWN)
            .map((issue) => ({
                id: issue.id,
                type: issue.type,
                message: issue.message.slice(0, MESSAGE_LENGTH),
                culprit: issue.culprit,
            }));

        await tx.alert.create({
            data: {
                id,
                projectId,
                kind,
                startedAt: now,
                endedAt: now,
                issueCount: claimed.length,
                issues,
            },
        });
        await queueStart(tx, projectId, id, now);
    });
}

// one project that can't be checked must not hold back the others, so it fails after they ran
export async function checkAlerts(now = new Date()): Promise<void> {
    const failures: unknown[] = [];

    async function attempt(run: () => Promise<void>): Promise<void> {
        try {
            await run();
        } catch (error) {
            failures.push(error);
        }
    }

    const rules = await prisma.alertRule.findMany({
        where: { enabled: true, kind: { in: ["ERROR_RATE", "SLOW"] } },
    });
    const to = floorToMinute(now);

    for (const windowMinutes of new Set(rules.map((rule) => rule.windowMinutes ?? 0))) {
        await attempt(async () => {
            const from = after(to, -windowMinutes * MINUTE_MS);
            const summaries = await summariesByProject({ from, to });

            for (const rule of rules) {
                if (rule.windowMinutes !== windowMinutes) continue;
                await attempt(() => checkRule(rule, summaries.get(rule.projectId), now));
            }
        });
    }

    const due = await prisma.issue.groupBy({
        by: ["projectId", "alertDue"],
        where: { alertDue: { not: null } },
    });

    for (const { projectId, alertDue } of due) {
        if (alertDue !== null) await attempt(() => alertIssues(projectId, alertDue, now));
    }

    if (failures.length > 0) throw failures[0];
}
