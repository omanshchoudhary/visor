import { Link, useParams, useSearchParams } from "react-router";

import { Label } from "@visorhq/ui";

import { listDeployMarks } from "../api/deploys.ts";
import type { DeployMark } from "../api/deploys.ts";
import { getRouteDetail } from "../api/metrics.ts";
import type { Range, RouteDetail } from "../api/metrics.ts";
import { ErrorsChart, TrafficChart } from "../components/metric-charts.tsx";
import { RouteLatencyHistogram } from "../components/route-latency-histogram.tsx";
import { RouteStatusBreakdown } from "../components/route-status-breakdown.tsx";
import { RangeChips } from "../components/range-chips.tsx";
import { RoutePanel, RouteTile } from "../components/route-ui.tsx";
import { Spinner } from "../components/spinner.tsx";
import { errorMessage } from "../components/ui.ts";
import { chartPoints } from "../metrics/chart-format.ts";
import { formatCount, formatMs, formatPercent } from "../metrics/format.ts";
import { errorRateTone, routesPath } from "../metrics/route-table.ts";
import { useRange } from "../metrics/use-range.ts";
import { useRefreshing } from "../metrics/use-refreshing.ts";

export function RouteDetailPage() {
    const { organizationId, projectId } = useParams<{
        organizationId: string;
        projectId: string;
    }>();
    const [params] = useSearchParams();
    const [range, setRange] = useRange();
    const method = params.get("method") ?? "";
    const route = params.get("route") ?? "";

    if (organizationId === undefined || projectId === undefined) {
        return null;
    }

    const back = (
        <Link
            to={routesPath(organizationId, projectId, range)}
            className="-my-2 w-fit py-2 text-xs text-fg-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
        >
            ← All routes
        </Link>
    );

    if (method === "" || route === "") {
        return (
            <section className="flex flex-col gap-4">
                <h1 className="sr-only">Route</h1>
                {back}
                <p role="alert" className="text-[13px] text-critical">
                    This link is missing a method or route. Pick one from the routes list.
                </p>
            </section>
        );
    }

    return (
        <section className="flex min-w-0 flex-col gap-8">
            <div className="flex flex-col gap-4">
                {back}
                <div className="flex flex-wrap items-end justify-between gap-5">
                    <div className="flex min-w-0 flex-col gap-3">
                        <Label>Route</Label>
                        <h1 className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-[22px] leading-snug font-medium">
                            <span className="text-fg-2">{method}</span>
                            <span className="min-w-0 break-all text-fg">{route}</span>
                        </h1>
                    </div>
                    <RangeChips range={range} onChange={setRange} />
                </div>
            </div>
            <DetailBody
                key={`${organizationId}:${projectId}:${method}:${route}`}
                organizationId={organizationId}
                projectId={projectId}
                method={method}
                route={route}
                range={range}
            />
        </section>
    );
}

type BodyProps = {
    organizationId: string;
    projectId: string;
    method: string;
    route: string;
    range: Range;
};

function DetailBody({ organizationId, projectId, method, route, range }: BodyProps) {
    const { data, error, loading } = useRefreshing(
        `${organizationId}:${projectId}:${method}:${route}:${range}`,
        async () => {
            const now = Date.now();
            const [detail, deploys] = await Promise.all([
                getRouteDetail(organizationId, projectId, method, route, range),
                listDeployMarks(organizationId, projectId, range),
            ]);

            return { ...detail, series: chartPoints(detail.series, now), deploys };
        },
    );

    if (error !== undefined && data === undefined) {
        return (
            <p role="alert" className="text-[13px] text-critical">
                {errorMessage(error)}
            </p>
        );
    }

    if (loading || data === undefined) {
        return <Spinner label="Loading route..." />;
    }

    return (
        <>
            {error === undefined ? null : (
                <p role="alert" className="text-[13px] text-critical">
                    Couldn't refresh. Showing the last numbers we had.
                </p>
            )}
            {data.requests === 0 ? <NoTraffic /> : <Detail data={data} range={range} />}
        </>
    );
}

function NoTraffic() {
    return (
        <div className="flex flex-col gap-2 border border-line bg-panel px-6 py-5">
            <span className="text-sm text-fg">No traffic in this range</span>
            <p className="text-[13px] leading-[1.7] text-fg-2">
                This route had no requests in the selected window. Try a longer range.
            </p>
        </div>
    );
}

function Detail({ data, range }: { data: RouteDetail & { deploys: DeployMark[] }; range: Range }) {
    return (
        <div className="flex min-w-0 flex-col gap-6">
            <div className="grid grid-cols-2 gap-px border border-line bg-line lg:grid-cols-5 [&>*:last-child]:col-span-2 lg:[&>*:last-child]:col-span-1">
                <RouteTile label="Requests" value={formatCount(data.requests)} />
                <RouteTile
                    label="5xx error rate"
                    value={formatPercent(data.errorRate)}
                    tone={errorRateTone(data.errorRate)}
                />
                <RouteTile label="p50" value={formatMs(data.p50)} />
                <RouteTile label="p95" value={formatMs(data.p95)} />
                <RouteTile label="p99" value={formatMs(data.p99)} />
            </div>
            <div className="grid min-w-0 gap-6 lg:grid-cols-2">
                <TrafficChart points={data.series} range={range} deploys={data.deploys} />
                <ErrorsChart
                    points={data.series}
                    range={range}
                    deploys={data.deploys}
                    failed={data.errorRate > 0}
                />
            </div>
            <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <RoutePanel title="Latency distribution">
                    <RouteLatencyHistogram buckets={data.latencyBuckets} />
                </RoutePanel>
                <RoutePanel title="Status breakdown">
                    <RouteStatusBreakdown statuses={data.statuses} />
                </RoutePanel>
            </div>
        </div>
    );
}
