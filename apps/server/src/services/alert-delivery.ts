import { canSendMail } from "../config.ts";
import { prisma } from "../db.ts";
import type { AlertChannel, Prisma } from "../generated/prisma/client.ts";
import { logger } from "../logger.ts";
import { alertText, toEmail, toSlack, type AlertIssue, type AlertText } from "./alert-text.ts";
import { sendMail } from "./mailer.ts";
import { createPeriodicJob, type Scheduler } from "./scheduler.ts";
import { decrypt } from "./secrets.ts";
import { DeliveryError, postToSlack } from "./slack.ts";

const BATCH_SIZE = 20;
const MAX_ATTEMPTS = 6;

const messageFields = {
    alert: {
        include: {
            project: { select: { id: true, name: true, organizationId: true, slack: true } },
        },
    },
} as const satisfies Prisma.AlertMessageInclude;

type Message = Prisma.AlertMessageGetPayload<{ include: typeof messageFields }>;

export async function sendToSlack(
    connection: { encryptedUrl: string },
    text: AlertText,
): Promise<void> {
    const url = decrypt(connection.encryptedUrl);

    if (url === undefined) {
        throw new DeliveryError("Visor can't read the saved Slack link. Connect it again.", true);
    }

    await postToSlack(url, toSlack(text));
}

export async function sendToEmail(to: string, text: AlertText): Promise<void> {
    if (!canSendMail) {
        throw new DeliveryError("This server can't send email.", true);
    }

    try {
        await sendMail({ to, ...toEmail(text) });
    } catch (error) {
        throw new DeliveryError("The mail server didn't accept the email.", false, error);
    }
}

// taking a message also books its next try, so a crash mid-send only delays it
async function claimBatch(now: Date): Promise<string[]> {
    const rows = await prisma.$queryRaw<{ id: string }[]>`
        UPDATE "AlertMessage"
        SET
            "attempts" = "attempts" + 1,
            "nextAttemptAt" = ${now}::timestamptz + interval '1 minute' * power(2, "attempts")
        WHERE "id" IN (
            SELECT "id"
            FROM "AlertMessage" AS "due"
            WHERE "status" = 'PENDING'::"AlertMessageStatus"
                AND "nextAttemptAt" <= ${now}
                AND NOT EXISTS (
                    SELECT 1
                    FROM "AlertMessage" AS "first"
                    WHERE "due"."phase" = 'END'::"AlertPhase"
                        AND "first"."alertId" = "due"."alertId"
                        AND "first"."phase" = 'START'::"AlertPhase"
                        AND "first"."channel" = "due"."channel"
                        AND "first"."userId" IS NOT DISTINCT FROM "due"."userId"
                        AND "first"."status" = 'PENDING'::"AlertMessageStatus"
                )
            ORDER BY "nextAttemptAt"
            LIMIT ${BATCH_SIZE}
            FOR UPDATE SKIP LOCKED
        )
        RETURNING "id"
    `;

    return rows.map((row) => row.id);
}

async function subscriberEmail(userId: string | null, project: Message["alert"]["project"]) {
    if (userId === null) return undefined;

    const subscriber = await prisma.user.findFirst({
        where: {
            id: userId,
            alertEmails: { some: { projectId: project.id } },
            memberships: { some: { organizationId: project.organizationId } },
        },
        select: { email: true },
    });

    return subscriber?.email;
}

async function send(message: Message): Promise<void> {
    const { project, ...alert } = message.alert;
    const issues = (alert.issues ?? []) as AlertIssue[];
    const text = alertText({ ...alert, issues }, message.phase, project);

    if (message.channel === "SLACK") {
        if (project.slack === null) throw new DeliveryError("Slack was disconnected.", true);
        await sendToSlack(project.slack, text);
        return;
    }

    const email = await subscriberEmail(message.userId, project);
    if (email === undefined) throw new DeliveryError("They no longer get these emails.", true);
    await sendToEmail(email, text);
}

export async function noteSlackResult(
    connection: { projectId: string; encryptedUrl: string } | null,
    error: string | null,
): Promise<void> {
    if (connection === null) return;

    await prisma.slackConnection.updateMany({
        where: {
            projectId: connection.projectId,
            encryptedUrl: connection.encryptedUrl,
            error: error === null ? { not: null } : undefined,
        },
        data: { error },
    });
}

async function deliver(message: Message): Promise<boolean> {
    const channel: AlertChannel = message.channel;
    const { slack } = message.alert.project;

    try {
        await send(message);
    } catch (error) {
        const reason = error instanceof DeliveryError ? error.message : "Something went wrong.";
        const gaveUp =
            message.attempts >= MAX_ATTEMPTS || (error instanceof DeliveryError && error.permanent);

        logger.warn(
            { err: error, channel, attempt: message.attempts, gaveUp },
            "alert not delivered",
        );
        if (gaveUp) {
            await prisma.alertMessage.update({
                where: { id: message.id },
                data: { status: "FAILED" },
            });
        }
        if (channel === "SLACK") await noteSlackResult(slack, reason);

        return false;
    }

    await prisma.alertMessage.update({ where: { id: message.id }, data: { status: "SENT" } });
    if (channel === "SLACK") await noteSlackResult(slack, null);

    return true;
}

export async function deliverAlerts(now = new Date()): Promise<number> {
    let sent = 0;

    for (;;) {
        const ids = await claimBatch(now);
        const messages = await prisma.alertMessage.findMany({
            where: { id: { in: ids } },
            include: messageFields,
        });
        const results = await Promise.allSettled(messages.map(deliver));

        sent += results.filter((result) => result.status === "fulfilled" && result.value).length;
        if (ids.length < BATCH_SIZE) return sent;
    }
}

export function createDeliveryJob(options: { intervalMs: number }): Scheduler {
    return createPeriodicJob({
        intervalMs: options.intervalMs,
        errorMessage: "alert delivery failed",
        onTick: deliverAlerts,
    });
}
