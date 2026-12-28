import type { ProjectActivity } from "../api/projects.ts";

export type StatusTone = "good" | "warning" | "critical";

export function statusTone(statusCode: number): StatusTone {
    if (statusCode >= 500) return "critical";
    if (statusCode >= 400) return "warning";

    return "good";
}

export type ActivityState = "waiting" | "quiet" | "live";

// events are deleted sooner than the numbers made from them
export function activityState({ lastEvent, hasHistory }: ProjectActivity): ActivityState {
    if (lastEvent !== null) return "live";

    return hasHistory === true ? "quiet" : "waiting";
}

export function isRecentEvent(at: string, now: number): boolean {
    return now - new Date(at).getTime() <= 3_600_000;
}

export function timeAgo(at: string, now: number): string {
    const seconds = Math.max(0, Math.round((now - new Date(at).getTime()) / 1000));

    if (seconds < 5) return "just now";
    if (seconds < 60) return `${seconds}s ago`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;

    return `${Math.floor(seconds / 86_400)}d ago`;
}

export const KEY_ENV = "VISOR_INGEST_KEY";

export function middlewareSnippet(url: string): string {
    return [
        `import { visor } from "@visorhq/node";`,
        ``,
        `const v = visor({`,
        `    url: "${url}",`,
        `    key: process.env.${KEY_ENV},`,
        `});`,
        ``,
        `app.use(v);`,
        ``,
        `// your routes`,
        ``,
        `app.use(v.errorHandler());`,
    ].join("\n");
}

export function envLine(key: string | undefined): string {
    return `${KEY_ENV}=${key ?? "<your ingest key>"}`;
}
