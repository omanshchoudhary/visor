import { config } from "../config.ts";
import type { AlertKind, AlertPhase } from "../generated/prisma/client.ts";
import { escapeSlack } from "./slack.ts";

export type AlertIssue = {
    id: string;
    type: string;
    message: string;
    culprit: string;
};

export type AlertFacts = {
    kind: AlertKind;
    startedAt: Date;
    endedAt: Date | null;
    value: number | null;
    threshold: number | null;
    windowMinutes: number | null;
    issueCount: number | null;
    issues: AlertIssue[];
};

export type AlertProject = {
    id: string;
    name: string;
    organizationId: string;
};

export type AlertText = {
    title: string;
    lines: string[];
    url: string;
};

function percent(share: number): string {
    return `${Number((share * 100).toFixed(2))}%`;
}

function duration(ms: number): string {
    return ms >= 1000 ? `${Number((ms / 1000).toFixed(2))} s` : `${Math.round(ms)} ms`;
}

function minutes(count: number): string {
    return count === 1 ? "1 minute" : `${count} minutes`;
}

function lasted(from: Date, to: Date): string {
    const total = Math.max(1, Math.round((to.getTime() - from.getTime()) / 60_000));
    if (total < 60) return minutes(total);

    return total % 60 === 0 ? `${total / 60} h` : `${Math.floor(total / 60)} h ${total % 60} min`;
}

function projectUrl(project: AlertProject): string {
    const base = config.APP_URL.replace(/\/+$/, "");

    return `${base}/orgs/${project.organizationId}/projects/${project.id}`;
}

function issueText(alert: AlertFacts, project: AlertProject): AlertText {
    const count = alert.issueCount ?? alert.issues.length;
    const [only] = alert.issues;
    const isNew = alert.kind === "NEW_ISSUE";
    const single = isNew ? "New bug in" : "A fixed bug came back in";
    const many = isNew ? `${count} new bugs in` : `${count} fixed bugs came back in`;
    const url = `${projectUrl(project)}/issues`;
    const hidden = count - alert.issues.length;

    return {
        title: `${count === 1 ? single : many} ${project.name}`,
        lines: [
            ...alert.issues.map(
                (issue) =>
                    `${issue.type}: ${issue.message === "" ? "(no message)" : issue.message} in ${issue.culprit}`,
            ),
            ...(hidden > 0 ? [`and ${hidden} more`] : []),
        ],
        url: count === 1 && only !== undefined ? `${url}/${only.id}` : url,
    };
}

export function alertText(alert: AlertFacts, phase: AlertPhase, project: AlertProject): AlertText {
    if (alert.kind === "NEW_ISSUE" || alert.kind === "REGRESSION") {
        return issueText(alert, project);
    }

    const errors = alert.kind === "ERROR_RATE";
    const url = `${projectUrl(project)}?range=1h`;

    if (phase === "END") {
        const time = lasted(alert.startedAt, alert.endedAt ?? alert.startedAt);

        return {
            title: `${errors ? "Error rate is" : "Response times are"} back to normal in ${project.name}`,
            lines: [`The problem lasted ${time}.`],
            url,
        };
    }

    const value = alert.value ?? 0;
    const threshold = alert.threshold ?? 0;
    const window =
        alert.windowMinutes === 1
            ? "in the last minute"
            : `in the last ${minutes(alert.windowMinutes ?? 0)}`;

    return {
        title: `${errors ? "High error rate" : "Slow responses"} in ${project.name}`,
        lines: [
            errors
                ? `${percent(value)} of requests failed ${window}. Your limit is ${percent(threshold)}.`
                : `The slowest 5% of requests took ${duration(value)} or longer ${window}. Your limit is ${duration(threshold)}.`,
        ],
        url,
    };
}

export function testText(project: AlertProject): AlertText {
    return {
        title: `Test alert from ${project.name}`,
        lines: ["Alerts for this project will arrive here."],
        url: `${projectUrl(project)}/alerts`,
    };
}

export function toSlack(text: AlertText): string {
    return [
        `*${escapeSlack(text.title)}*`,
        ...text.lines.map(escapeSlack),
        `<${text.url}|Open in Visor>`,
    ].join("\n");
}

export function toEmail(text: AlertText): { subject: string; text: string } {
    return {
        subject: text.title,
        text: [
            ...text.lines,
            "",
            `Open in Visor: ${text.url}`,
            "",
            "You get this because you turned on alert emails for this project.",
        ].join("\n"),
    };
}
