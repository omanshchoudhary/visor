import type { IssueState, Occurrence, StackFrame } from "../api/issues.ts";
import type { Range } from "../api/metrics.ts";
import { DEFAULT_RANGE, RANGE_NAMES } from "./format.ts";

const RANGE_DAYS: Record<Range, number> = { "1h": 1 / 24, "24h": 1, "7d": 7, "30d": 30 };

export function parseIssueState(value: string | null): IssueState {
    return value === "resolved" ? "resolved" : "open";
}

function withQuery(path: string, range: Range, status: IssueState): string {
    const query = new URLSearchParams();
    if (range !== DEFAULT_RANGE) query.set("range", range);
    if (status === "resolved") query.set("status", status);
    const text = query.toString();

    return text === "" ? path : `${path}?${text}`;
}

export function issuesPath(
    organizationId: string,
    projectId: string,
    range: Range,
    status: IssueState,
): string {
    return withQuery(`/orgs/${organizationId}/projects/${projectId}/issues`, range, status);
}

export function issuePath(
    organizationId: string,
    projectId: string,
    issueId: string,
    range: Range,
): string {
    return withQuery(
        `/orgs/${organizationId}/projects/${projectId}/issues/${issueId}`,
        range,
        "open",
    );
}

export function keptNote(range: Range, keptDays: number): string | undefined {
    if (RANGE_DAYS[range] <= keptDays) return undefined;

    const days = keptDays === 1 ? "1 day" : `${keptDays} days`;

    return `Visor keeps each error for ${days}, so "${RANGE_NAMES[range]}" only counts the last ${days}. All time counts everything.`;
}

export function countErrors(count: number): string {
    return `${new Intl.NumberFormat("en-US").format(count)} ${count === 1 ? "error" : "errors"}`;
}

export function frameLocation(frame: StackFrame): string {
    if (frame.file === "") return "unknown file";
    if (frame.line === null) return frame.file;
    if (frame.column === null) return `${frame.file}:${frame.line}`;

    return `${frame.file}:${frame.line}:${frame.column}`;
}

// express handlers often have no name, and then the route says more
export function brokeIn(
    top: StackFrame,
    { stack, method, route }: Pick<Occurrence, "method" | "route"> & { stack: StackFrame[] },
): string {
    const named = stack.find(
        (frame) => frame.file === top.file && !frame.function.endsWith("<anonymous>"),
    );

    return named?.function ?? `${method} ${route}`;
}

export type FrameGroup = { app: boolean; start: number; frames: StackFrame[] };

export function groupFrames(frames: StackFrame[]): FrameGroup[] {
    const groups: FrameGroup[] = [];

    frames.forEach((frame, index) => {
        const last = groups.at(-1);
        if (last !== undefined && last.app === frame.app) last.frames.push(frame);
        else groups.push({ app: frame.app, start: index, frames: [frame] });
    });

    return groups;
}

export function trendText(trend: number[]): string {
    const half = Math.floor(trend.length / 2);
    const sum = (points: number[]) => points.reduce((total, count) => total + count, 0);

    return `${countErrors(sum(trend.slice(0, half)))} in the older half, ${countErrors(sum(trend.slice(half)))} in the newer half`;
}

export function sharedRoute(
    occurrences: Pick<Occurrence, "method" | "route">[],
): string | undefined {
    const [first] = occurrences;
    if (first === undefined) return undefined;

    return occurrences.every((item) => item.method === first.method && item.route === first.route)
        ? `${first.method} ${first.route}`
        : undefined;
}
