import type { Range, RouteDetail, RouteStat } from "../api/metrics.ts";
import { DEFAULT_RANGE } from "./format.ts";

export const SORT_KEYS = ["method", "route", "requests", "errorRate", "p50", "p95", "p99"] as const;
export type SortKey = (typeof SORT_KEYS)[number];
export type SortDir = "asc" | "desc";

export const DEFAULT_SORT: SortKey = "requests";

export type TableState = {
    sort: SortKey;
    dir: SortDir;
    q: string;
};

function isText(key: SortKey): boolean {
    return key === "method" || key === "route";
}

export function defaultDir(key: SortKey): SortDir {
    return isText(key) ? "asc" : "desc";
}

export function parseTableState(params: URLSearchParams): TableState {
    const sort = SORT_KEYS.find((key) => key === params.get("sort")) ?? DEFAULT_SORT;
    const rawDir = params.get("dir");
    const dir: SortDir = rawDir === "asc" || rawDir === "desc" ? rawDir : defaultDir(sort);

    return { sort, dir, q: params.get("q") ?? "" };
}

export function writeTableState(current: URLSearchParams, state: TableState): URLSearchParams {
    const next = new URLSearchParams(current);

    if (state.sort === DEFAULT_SORT) next.delete("sort");
    else next.set("sort", state.sort);

    if (state.dir === defaultDir(state.sort)) next.delete("dir");
    else next.set("dir", state.dir);

    if (state.q === "") next.delete("q");
    else next.set("q", state.q);

    return next;
}

export function nextSort(state: TableState, key: SortKey): TableState {
    if (state.sort !== key) return { ...state, sort: key, dir: defaultDir(key) };

    return { ...state, dir: state.dir === "asc" ? "desc" : "asc" };
}

function compareText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

export function sortRoutes(routes: RouteStat[], sort: SortKey, dir: SortDir): RouteStat[] {
    const sign = dir === "asc" ? 1 : -1;

    return [...routes].sort((a, b) => {
        const left = a[sort];
        const right = b[sort];
        const primary =
            typeof left === "string" && typeof right === "string"
                ? compareText(left, right)
                : Number(left) - Number(right);

        if (primary !== 0) return primary * sign;

        return compareText(a.route, b.route) || compareText(a.method, b.method);
    });
}

export function filterRoutes(routes: RouteStat[], query: string): RouteStat[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);

    if (terms.length === 0) return routes;

    return routes.filter((route) => {
        const haystack = `${route.method} ${route.route}`.toLowerCase();
        return terms.every((term) => haystack.includes(term));
    });
}

export function routesPath(organizationId: string, projectId: string, range: Range): string {
    const base = `/orgs/${organizationId}/projects/${projectId}/routes`;

    return range === DEFAULT_RANGE ? base : `${base}?range=${range}`;
}

export function routeDetailPath(
    organizationId: string,
    projectId: string,
    method: string,
    route: string,
    range: Range,
): string {
    const query = new URLSearchParams({ method, route });
    if (range !== DEFAULT_RANGE) query.set("range", range);

    return `/orgs/${organizationId}/projects/${projectId}/routes/detail?${query.toString()}`;
}

export type RateTone = "warning" | "critical" | undefined;

export function errorRateTone(rate: number): RateTone {
    if (rate >= 0.05) return "critical";
    if (rate >= 0.01) return "warning";
    return undefined;
}

export function formatEdge(ms: number): string {
    return ms >= 1000 ? `${Number((ms / 1000).toFixed(1))} s` : `${ms} ms`;
}

export type Band = {
    label: string;
    range: string;
    count: number;
};

export function latencyBands(buckets: RouteDetail["latencyBuckets"]): Band[] {
    const bands = buckets.map((bucket, index) => {
        const lower = index === 0 ? undefined : buckets[index - 1]?.upToMs;

        if (bucket.upToMs === null) {
            const edge = formatEdge(lower ?? 0);
            return { label: `> ${edge}`, range: `Slower than ${edge}`, count: bucket.count };
        }

        const upper = formatEdge(bucket.upToMs);
        return {
            label: `≤ ${upper}`,
            range:
                lower === undefined || lower === null
                    ? `Up to ${upper}`
                    : `${formatEdge(lower)} to ${upper}`,
            count: bucket.count,
        };
    });

    const first = bands.findIndex((band) => band.count > 0);
    if (first === -1) return [];
    const last = bands.findLastIndex((band) => band.count > 0);

    return bands.slice(Math.max(0, first - 1), Math.min(bands.length, last + 2));
}

export type StatusShare = {
    status: RouteDetail["statuses"][number]["status"];
    count: number;
    share: number;
};

export function statusShares(statuses: RouteDetail["statuses"]): StatusShare[] {
    const total = statuses.reduce((sum, entry) => sum + entry.count, 0);

    return statuses.map((entry) => ({
        ...entry,
        share: total === 0 ? 0 : entry.count / total,
    }));
}
