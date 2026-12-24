import type { AlertHistoryItem, AlertKind } from "../api/alerts.ts";
import { formatMs, formatPercent } from "./format.ts";

export const RULE_TITLES: Record<AlertKind, string> = {
    ERROR_RATE: "High error rate",
    SLOW: "Slow responses",
    NEW_ISSUE: "New bug",
    REGRESSION: "Fixed bug came back",
};

type NumberField = {
    unit: string;
    min: number;
    max: number;
    step: number;
    toInput: (threshold: number) => number;
    fromInput: (value: number) => number;
};

export const THRESHOLDS: Partial<Record<AlertKind, NumberField>> = {
    ERROR_RATE: {
        unit: "%",
        min: 0.1,
        max: 99,
        step: 0.1,
        toInput: (threshold) => Number((threshold * 100).toFixed(2)),
        fromInput: (value) => Number((value / 100).toFixed(4)),
    },
    SLOW: {
        unit: "ms",
        min: 1,
        max: 60_000,
        step: 1,
        toInput: (threshold) => threshold,
        fromInput: (value) => value,
    },
};

export function lasted(from: string, to: string): string {
    const minutes = Math.max(
        1,
        Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60_000),
    );
    if (minutes < 60) return `${minutes} min`;

    return minutes % 60 === 0
        ? `${minutes / 60} h`
        : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function historyTitle(alert: Pick<AlertHistoryItem, "kind" | "issueCount">): string {
    const count = alert.issueCount ?? 1;
    if (count === 1) return RULE_TITLES[alert.kind];

    return alert.kind === "NEW_ISSUE" ? `${count} new bugs` : `${count} fixed bugs came back`;
}

export function historyDetail(
    alert: Pick<AlertHistoryItem, "kind" | "value" | "threshold" | "windowMinutes">,
): string | undefined {
    if (alert.value === null || alert.threshold === null) return undefined;

    const window = `in ${alert.windowMinutes ?? 0} min`;

    return alert.kind === "ERROR_RATE"
        ? `${formatPercent(alert.value)} of requests failed ${window}, limit ${formatPercent(alert.threshold)}`
        : `Slowest 5% took ${formatMs(alert.value)} or longer ${window}, limit ${formatMs(alert.threshold)}`;
}
