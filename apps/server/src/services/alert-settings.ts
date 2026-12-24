import { canSendMail } from "../config.ts";
import { prisma } from "../db.ts";
import { HttpError } from "../errors.ts";
import type { AlertChannel, AlertKind } from "../generated/prisma/client.ts";
import { requireMembership } from "./access.ts";
import { noteSlackResult, sendToEmail, sendToSlack } from "./alert-delivery.ts";
import { MIN_REQUESTS } from "./alert-state.ts";
import { testText, type AlertIssue } from "./alert-text.ts";
import { requireProject } from "./projects.ts";
import { testAlertRateLimiter } from "./rate-limit.ts";
import { encrypt } from "./secrets.ts";
import { DeliveryError, isSlackWebhook } from "./slack.ts";

const HISTORY_LIMIT = 50;
const ENDING_LENGTH = 4;
const KIND_ORDER: AlertKind[] = ["ERROR_RATE", "SLOW", "NEW_ISSUE", "REGRESSION"];

export type AlertRuleSummary = {
    kind: AlertKind;
    enabled: boolean;
    threshold: number | null;
    windowMinutes: number | null;
    firingSince: Date | null;
};

export type AlertSettings = {
    minRequests: number;
    rules: AlertRuleSummary[];
    slack: { ending: string; error: string | null; connectedAt: Date } | null;
    email: { available: boolean; subscribed: boolean };
};

export type AlertHistoryItem = {
    id: string;
    kind: AlertKind;
    startedAt: Date;
    endedAt: Date | null;
    value: number | null;
    threshold: number | null;
    windowMinutes: number | null;
    issueCount: number | null;
    issues: AlertIssue[];
};

export type UpdateRuleInput = {
    enabled?: boolean;
    threshold?: number;
    windowMinutes?: number;
};

export async function getAlertSettings(
    actorUserId: string,
    organizationId: string,
    projectId: string,
): Promise<AlertSettings> {
    await requireMembership(actorUserId, organizationId, "VIEWER");
    await requireProject(organizationId, projectId);

    const [rules, slack, subscribed] = await Promise.all([
        prisma.alertRule.findMany({ where: { projectId } }),
        prisma.slackConnection.findUnique({ where: { projectId } }),
        prisma.alertEmail.count({ where: { projectId, userId: actorUserId } }),
    ]);
    const firing = await prisma.alert.findMany({
        where: { id: { in: rules.flatMap((rule) => rule.firingAlertId ?? []) } },
        select: { id: true, startedAt: true },
    });

    return {
        minRequests: MIN_REQUESTS,
        rules: rules
            .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
            .map((rule) => ({
                kind: rule.kind,
                enabled: rule.enabled,
                threshold: rule.threshold,
                windowMinutes: rule.windowMinutes,
                firingSince:
                    firing.find((alert) => alert.id === rule.firingAlertId)?.startedAt ?? null,
            })),
        slack:
            slack === null
                ? null
                : { ending: slack.ending, error: slack.error, connectedAt: slack.createdAt },
        email: { available: canSendMail, subscribed: subscribed > 0 },
    };
}

export async function listAlerts(
    actorUserId: string,
    organizationId: string,
    projectId: string,
): Promise<AlertHistoryItem[]> {
    await requireMembership(actorUserId, organizationId, "VIEWER");
    await requireProject(organizationId, projectId);

    return readAlerts(projectId);
}

export async function readAlerts(projectId: string): Promise<AlertHistoryItem[]> {
    const alerts = await prisma.alert.findMany({
        where: { projectId },
        orderBy: [{ startedAt: "desc" }, { id: "asc" }],
        take: HISTORY_LIMIT,
        omit: { projectId: true },
    });

    return alerts.map((alert) => ({ ...alert, issues: (alert.issues ?? []) as AlertIssue[] }));
}

export async function updateRule(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    kind: AlertKind,
    input: UpdateRuleInput,
    now = new Date(),
): Promise<void> {
    await requireMembership(actorUserId, organizationId, "MEMBER");
    await requireProject(organizationId, projectId);

    await prisma.$transaction(async (tx) => {
        const rule = await tx.alertRule.update({
            where: { projectId_kind: { projectId, kind } },
            data: input,
        });
        if (rule.enabled || rule.firingAlertId === null) return;

        // switching a rule off ends its alert without a message
        await tx.alert.update({ where: { id: rule.firingAlertId }, data: { endedAt: now } });
        await tx.alertRule.update({
            where: { projectId_kind: { projectId, kind } },
            data: { firingAlertId: null },
        });
    });
}

export async function connectSlack(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    url: string,
): Promise<void> {
    await requireMembership(actorUserId, organizationId, "ADMIN");
    await requireProject(organizationId, projectId);

    if (!isSlackWebhook(url)) {
        throw new HttpError(
            400,
            "That isn't a Slack webhook link. It starts with https://hooks.slack.com/services/",
        );
    }

    const connection = {
        encryptedUrl: encrypt(url),
        ending: url.slice(-ENDING_LENGTH),
        error: null,
        createdAt: new Date(),
    };

    await prisma.slackConnection.upsert({
        where: { projectId },
        create: { projectId, ...connection },
        update: connection,
    });
}

export async function disconnectSlack(
    actorUserId: string,
    organizationId: string,
    projectId: string,
): Promise<void> {
    await requireMembership(actorUserId, organizationId, "ADMIN");
    await requireProject(organizationId, projectId);

    await prisma.slackConnection.deleteMany({ where: { projectId } });
}

export async function setEmailAlerts(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    subscribed: boolean,
): Promise<void> {
    await requireMembership(actorUserId, organizationId, "VIEWER");
    await requireProject(organizationId, projectId);

    const subscription = { projectId, userId: actorUserId };

    if (!subscribed) {
        await prisma.alertEmail.deleteMany({ where: subscription });
        return;
    }

    if (!canSendMail) {
        throw new HttpError(409, "This server can't send email");
    }

    await prisma.alertEmail.createMany({ data: [subscription], skipDuplicates: true });
}

export async function sendTestAlert(
    actorUserId: string,
    organizationId: string,
    projectId: string,
    channel: AlertChannel,
): Promise<void> {
    await requireMembership(actorUserId, organizationId, "MEMBER");
    const project = await requireProject(organizationId, projectId);
    const slack = await prisma.slackConnection.findUnique({ where: { projectId } });

    if (channel === "SLACK" && slack === null) {
        throw new HttpError(409, "Connect Slack first");
    }

    testAlertRateLimiter.consume(projectId, 1);

    try {
        if (channel === "SLACK" && slack !== null) {
            await sendToSlack(slack, testText(project));
            await noteSlackResult(slack, null);
            return;
        }

        const actor = await prisma.user.findUniqueOrThrow({
            where: { id: actorUserId },
            select: { email: true },
        });
        await sendToEmail(actor.email, testText(project));
    } catch (error) {
        if (!(error instanceof DeliveryError)) throw error;
        if (channel === "SLACK") await noteSlackResult(slack, error.message);
        throw new HttpError(502, error.message);
    }
}
