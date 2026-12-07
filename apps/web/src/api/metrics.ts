import { api } from "./client.ts";

export const RANGES = ["1h", "24h", "7d", "30d"] as const;
export type Range = (typeof RANGES)[number];

export type Summary = {
    requests: number;
    errorRate: number;
    p50: number;
    p95: number;
    p99: number;
};

export type Overview = Summary & {
    previous: Summary;
};

export type SeriesPoint = {
    t: string;
    requests: number;
    errors: number;
    p50: number;
    p95: number;
};

export type RouteStat = Summary & {
    route: string;
    method: string;
};

export type RouteDetail = RouteStat & {
    series: SeriesPoint[];
    statuses: { status: "success" | "4xx" | "5xx"; count: number }[];
    latencyBuckets: { upToMs: number | null; count: number }[];
};

function base(organizationId: string, projectId: string): string {
    return `/orgs/${organizationId}/projects/${projectId}/metrics`;
}

export function getOverview(organizationId: string, projectId: string, range: Range) {
    return api.get<Overview>(`${base(organizationId, projectId)}/overview?range=${range}`);
}

export function getSeries(organizationId: string, projectId: string, range: Range) {
    return api.get<SeriesPoint[]>(`${base(organizationId, projectId)}/series?range=${range}`);
}

export function listRouteStats(organizationId: string, projectId: string, range: Range) {
    return api.get<RouteStat[]>(`${base(organizationId, projectId)}/routes?range=${range}`);
}

export function getRouteDetail(
    organizationId: string,
    projectId: string,
    method: string,
    route: string,
    range: Range,
) {
    const query = new URLSearchParams({ range, method, route });

    return api.get<RouteDetail>(`${base(organizationId, projectId)}/route?${query.toString()}`);
}
