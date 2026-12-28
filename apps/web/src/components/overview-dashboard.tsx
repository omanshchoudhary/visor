import { useState } from "react";
import { Link } from "react-router";

import { Label, cx } from "@visorhq/ui";

import { listDeployMarks } from "../api/deploys.ts";
import type { DeployMark } from "../api/deploys.ts";
import { getOverview, getSeries, listRouteStats } from "../api/metrics.ts";
import type { Overview, Range, RouteStat } from "../api/metrics.ts";
import { chartPoints } from "../metrics/chart-format.ts";
import type { ChartPoint } from "../metrics/chart-format.ts";
import {
    DEFAULT_RANGE,
    RANGE_NAMES,
    delta,
    formatCount,
    formatMs,
    formatPercent,
} from "../metrics/format.ts";
import { errorRateTone } from "../metrics/route-table.ts";
import type { RateTone } from "../metrics/route-table.ts";
import type { DeltaTone } from "../metrics/format.ts";
import { useRange } from "../metrics/use-range.ts";
import { useRefreshing } from "../metrics/use-refreshing.ts";
import { ErrorsChart, LatencyChart, TrafficChart } from "./metric-charts.tsx";
import { RangeChips } from "./range-chips.tsx";
import { Spinner } from "./spinner.tsx";

const TOP = 5;

const toneText: Record<DeltaTone, string> = {
    good: "text-good",
    bad: "text-critical",
    neutral: "text-fg-2",
};

type Data = {
    overview: Overview;
    series: ChartPoint[];
    routes: RouteStat[];
    deploys: DeployMark[];
};

type TileProps = {
    label: string;
    value: string;
    change: { label: string; tone: DeltaTone };
    tone?: RateTone;
};

function Tile({ label, value, change, tone }: TileProps) {
    return (
        <div className="flex min-w-0 flex-col gap-3 bg-panel px-5 py-4">
            <Label>{label}</Label>
            <span
                className={cx(
                    "font-display text-[24px] leading-none font-semibold tracking-[-0.02em] break-words sm:text-[28px]",
                    tone === "critical"
                        ? "text-critical"
                        : tone === "warning"
                          ? "text-warning"
                          : "text-fg",
                )}
            >
                {value}
            </span>
            <span className="text-xs text-muted">
                <span className={toneText[change.tone]}>{change.label}</span> vs previous
            </span>
        </div>
    );
}

function Tiles({ overview }: { overview: Overview }) {
    const { previous } = overview;

    return (
        <div className="grid grid-cols-2 gap-px border border-line bg-line lg:grid-cols-4">
            <Tile
                label="Requests"
                value={formatCount(overview.requests)}
                change={delta(overview.requests, previous.requests, false)}
            />
            <Tile
                label="5xx error rate"
                value={formatPercent(overview.errorRate)}
                tone={errorRateTone(overview.errorRate)}
                change={delta(overview.errorRate, previous.errorRate, true)}
            />
            <Tile
                label="p50 latency"
                value={formatMs(overview.p50)}
                change={delta(overview.p50, previous.p50, true)}
            />
            <Tile
                label="p95 latency"
                value={formatMs(overview.p95)}
                change={delta(overview.p95, previous.p95, true)}
            />
        </div>
    );
}

type Paths = { routes: string; detail: (route: RouteStat) => string };

function RoutePanel({
    title,
    routes,
    metric,
    emptyText,
    paths,
}: {
    title: string;
    routes: RouteStat[];
    metric: (route: RouteStat) => string;
    emptyText: string;
    paths: Paths;
}) {
    return (
        <section className="flex min-w-0 flex-col border border-line bg-panel">
            <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
                <Label>{title}</Label>
                <Link to={paths.routes} className="-my-2 py-2 text-xs text-fg-2 hover:text-fg">
                    View all routes →
                </Link>
            </div>
            {routes.length === 0 ? (
                <p className="px-5 py-6 text-[13px] text-muted">{emptyText}</p>
            ) : (
                <ol className="flex flex-col">
                    {routes.map((route) => (
                        <li
                            key={`${route.method} ${route.route}`}
                            className="border-b border-line last:border-b-0"
                        >
                            <Link
                                to={paths.detail(route)}
                                className="flex items-baseline gap-3 px-5 py-3 text-[13px] hover:bg-surface"
                            >
                                <span className="w-14 shrink-0 text-fg-2">{route.method}</span>
                                <span
                                    title={route.route}
                                    className="min-w-0 flex-1 truncate text-fg"
                                >
                                    {route.route}
                                </span>
                                <span className="shrink-0 text-fg">{metric(route)}</span>
                            </Link>
                        </li>
                    ))}
                </ol>
            )}
        </section>
    );
}

function slowest(routes: RouteStat[]): RouteStat[] {
    return routes
        .filter((route) => route.requests > 0)
        .sort((a, b) => b.p95 - a.p95)
        .slice(0, TOP);
}

function failing(routes: RouteStat[]): RouteStat[] {
    return routes
        .filter((route) => route.errorRate > 0)
        .sort((a, b) => b.errorRate - a.errorRate || b.requests - a.requests)
        .slice(0, TOP);
}

function Body({ data, range, paths }: { data: Data; range: Range; paths: Paths }) {
    if (data.overview.requests === 0) {
        return (
            <div className="flex flex-col gap-2 border border-line bg-panel px-6 py-8">
                <p className="text-sm text-fg">No traffic in this range</p>
                <p className="max-w-[520px] text-[13px] leading-[1.7] text-fg-2">
                    {range === "30d"
                        ? "Nothing was recorded in the last 30 days."
                        : "Try a longer range."}{" "}
                    New events show up here within a couple of minutes.
                </p>
            </div>
        );
    }

    return (
        <>
            <Tiles overview={data.overview} />
            <TrafficChart points={data.series} range={range} deploys={data.deploys} />
            <div className="grid gap-6 lg:grid-cols-2">
                <ErrorsChart
                    points={data.series}
                    range={range}
                    deploys={data.deploys}
                    failed={data.overview.errorRate > 0}
                />
                <LatencyChart points={data.series} range={range} deploys={data.deploys} />
            </div>
            <div className="grid gap-6 lg:grid-cols-2">
                <RoutePanel
                    title="Slowest routes"
                    routes={slowest(data.routes)}
                    metric={(route) => `p95 ${formatMs(route.p95)}`}
                    emptyText="No routes in this range."
                    paths={paths}
                />
                <RoutePanel
                    title="Most failing routes"
                    routes={failing(data.routes)}
                    metric={(route) => `${formatPercent(route.errorRate)} 5xx`}
                    emptyText="No 5xx errors in this range."
                    paths={paths}
                />
            </div>
        </>
    );
}

type OverviewDashboardProps = { organizationId: string; projectId: string };

export function OverviewDashboard({ organizationId, projectId }: OverviewDashboardProps) {
    const [range, setRange] = useRange();
    const { data, error, loading } = useRefreshing<Data>(
        `${organizationId}:${projectId}:${range}`,
        async () => {
            const now = Date.now();
            const [overview, series, routes, deploys] = await Promise.all([
                getOverview(organizationId, projectId, range),
                getSeries(organizationId, projectId, range),
                listRouteStats(organizationId, projectId, range),
                listDeployMarks(organizationId, projectId, range),
            ]);
            return { overview, series: chartPoints(series, now), routes, deploys };
        },
    );

    const [shown, setShown] = useState<{ data: Data; range: Range } | undefined>(undefined);
    if (data !== undefined && shown?.data !== data) setShown({ data, range });
    const stale = loading && shown !== undefined;

    const base = `/orgs/${organizationId}/projects/${projectId}/routes`;
    const paths: Paths = {
        routes: range === DEFAULT_RANGE ? base : `${base}?range=${range}`,
        detail: (route) => {
            const query = new URLSearchParams({ method: route.method, route: route.route });
            if (range !== DEFAULT_RANGE) query.set("range", range);
            return `${base}/detail?${query.toString()}`;
        },
    };

    return (
        <section aria-labelledby="overview-title" className="flex flex-col gap-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                    <h2 id="overview-title" className="text-sm text-fg">
                        Overview
                    </h2>
                    <span className="text-xs text-muted">{RANGE_NAMES[range]}</span>
                    {data !== undefined && error !== undefined ? (
                        <span role="alert" className="text-xs text-critical">
                            Refresh failed, showing the last data
                        </span>
                    ) : null}
                </div>
                <RangeChips range={range} onChange={setRange} />
            </div>
            {stale ? (
                <div aria-busy="true" className="flex flex-col gap-6 opacity-50">
                    <Body data={shown.data} range={shown.range} paths={paths} />
                </div>
            ) : loading ? (
                <Spinner label="Loading metrics..." />
            ) : data === undefined ? (
                <p role="alert" className="text-[13px] text-critical">
                    Couldn't load metrics. Retrying every 30 seconds.
                </p>
            ) : (
                <Body data={data} range={range} paths={paths} />
            )}
        </section>
    );
}
