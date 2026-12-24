import type { AlertKind } from "../generated/prisma/client.ts";

export const MIN_REQUESTS = 20;
export const QUIET_AFTER_END_MS = 30 * 60_000;
export const QUIET_AFTER_ISSUES_MS = 10 * 60_000;

export const DEFAULT_RULES: {
    kind: AlertKind;
    threshold: number | null;
    windowMinutes: number | null;
}[] = [
    { kind: "ERROR_RATE", threshold: 0.05, windowMinutes: 5 },
    { kind: "SLOW", threshold: 1000, windowMinutes: 5 },
    { kind: "NEW_ISSUE", threshold: null, windowMinutes: null },
    { kind: "REGRESSION", threshold: null, windowMinutes: null },
];

export type Reading = "bad" | "good" | "unknown";

export type RuleState = {
    firing: boolean;
    quietUntil: Date | null;
};

export type Decision = "start" | "end" | "nothing";

// no traffic says nothing either way, and a few bad requests are not enough to wake anyone
export function readingOf(value: number, threshold: number, requests: number): Reading {
    if (requests === 0) return "unknown";
    if (value <= threshold) return "good";

    return requests >= MIN_REQUESTS ? "bad" : "unknown";
}

export function decide(state: RuleState, reading: Reading, now: Date): Decision {
    if (!state.firing && reading === "bad") {
        const quiet = state.quietUntil !== null && state.quietUntil > now;

        return quiet ? "nothing" : "start";
    }

    if (state.firing && reading === "good") return "end";

    return "nothing";
}
