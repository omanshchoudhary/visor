import { MIN_REQUESTS } from "./alert-state.ts";
import type { Summary } from "./metrics.ts";

const MIN_FAILED = 5;
const ERROR_RATE_STEP = 0.01;
const ERROR_RATE_FACTOR = 2;
const P95_STEP_MS = 100;
const P95_FACTOR = 1.5;

export type DeployProblem = "ERRORS" | "SLOW";
export type DeployVerdict = "WORSE" | "FINE" | "UNKNOWN";

type Side = Pick<Summary, "requests" | "errorRate" | "p95">;

// both a clear jump and a real amount, so one stray error never blames a deploy
export function problemsOf(before: Side, after: Side): DeployProblem[] {
    const problems: DeployProblem[] = [];
    const failed = Math.round(after.requests * after.errorRate);

    if (
        failed >= MIN_FAILED &&
        after.errorRate - before.errorRate >= ERROR_RATE_STEP &&
        after.errorRate >= before.errorRate * ERROR_RATE_FACTOR
    ) {
        problems.push("ERRORS");
    }

    if (after.p95 - before.p95 >= P95_STEP_MS && after.p95 >= before.p95 * P95_FACTOR) {
        problems.push("SLOW");
    }

    return problems;
}

export function judge(
    before: Side | undefined,
    after: Side | undefined,
): { verdict: DeployVerdict; problems: DeployProblem[] } {
    if (
        before === undefined ||
        after === undefined ||
        before.requests < MIN_REQUESTS ||
        after.requests < MIN_REQUESTS
    ) {
        return { verdict: "UNKNOWN", problems: [] };
    }

    const problems = problemsOf(before, after);

    return { verdict: problems.length > 0 ? "WORSE" : "FINE", problems };
}
