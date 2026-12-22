import type { ReactNode } from "react";
import {
    Area,
    AreaChart,
    Bar,
    BarChart,
    CartesianGrid,
    Line,
    LineChart,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";
import type { TooltipContentProps } from "recharts";

import { Label } from "@visorhq/ui";

import type { IssuePoint } from "../api/issues.ts";
import type { Range, SeriesPoint } from "../api/metrics.ts";
import {
    dayTicks,
    errorRate,
    formatPointTime,
    formatTick,
    hasAny,
} from "../metrics/chart-format.ts";
import { RANGE_NAMES, formatCount, formatMs, formatPercent } from "../metrics/format.ts";

type ChartProps = { points: SeriesPoint[]; range: Range };

type Series = { name: string; color: string };

const BLUE = "var(--color-series-blue)";
const AMBER = "var(--color-series-amber)";
const CRITICAL = "var(--color-critical)";
const HEIGHT = 200;
const MARGIN = { top: 8, right: 8, bottom: 0, left: 0 };
const TICK = { fill: "var(--color-muted)", fontSize: 11, fontFamily: "var(--font-mono)" };

function LineKey({ color }: { color: string }) {
    return <span className="inline-block h-0.5 w-3 shrink-0" style={{ background: color }} />;
}

function ChartFrame({
    title,
    legend,
    empty,
    emptyText,
    summary,
    children,
}: {
    title: string;
    legend?: Series[];
    empty: boolean;
    emptyText: string;
    summary?: string;
    children: ReactNode;
}) {
    return (
        <figure className="flex min-w-0 flex-col border border-line bg-panel">
            <figcaption className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
                <Label>{title}</Label>
                {legend === undefined ? null : (
                    <span className="flex items-center gap-4 text-xs text-fg-2">
                        {legend.map((series) => (
                            <span key={series.name} className="flex items-center gap-2">
                                <LineKey color={series.color} />
                                {series.name}
                            </span>
                        ))}
                    </span>
                )}
            </figcaption>
            {summary === undefined ? null : <p className="sr-only">{summary}</p>}
            <div className="relative px-2 pt-4 pb-2">
                {children}
                {empty ? (
                    <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-muted">
                        {emptyText}
                    </p>
                ) : null}
            </div>
        </figure>
    );
}

type Row = { name: string; color: string; value: string };

function TooltipBox({ time, rows, note }: { time: string; rows: Row[]; note?: string }) {
    return (
        <div className="flex min-w-[150px] flex-col gap-1.5 border border-line-strong bg-surface px-3 py-2.5 text-xs">
            <span className="text-muted">{time}</span>
            {rows.map((row) => (
                <span key={row.name} className="flex items-center justify-between gap-4">
                    <span className="flex items-center gap-2 text-fg-2">
                        <LineKey color={row.color} />
                        {row.name}
                    </span>
                    <span className="text-fg">{row.value}</span>
                </span>
            ))}
            {note === undefined ? null : <span className="text-muted">{note}</span>}
        </div>
    );
}

function tooltip<T = SeriesPoint>(render: (point: T) => ReactNode) {
    return ({ active, payload }: TooltipContentProps) => {
        const point = payload[0]?.payload as T | undefined;
        if (!active || point === undefined) return null;
        return render(point);
    };
}

function axes(
    points: { t: string }[],
    range: Range,
    formatY: (value: number) => string,
    maxFloor: number,
    empty: boolean,
    decimals = true,
) {
    return [
        <CartesianGrid key="grid" vertical={false} stroke="var(--color-line)" />,
        <XAxis
            key="x"
            dataKey="t"
            ticks={dayTicks(points, range)}
            tickFormatter={(value: string) => formatTick(value, range)}
            tick={TICK}
            tickLine={false}
            axisLine={{ stroke: "var(--color-line-strong)" }}
            minTickGap={32}
        />,
        <YAxis
            key="y"
            tickFormatter={formatY}
            tick={TICK}
            tickLine={false}
            axisLine={false}
            tickCount={3}
            allowDecimals={decimals}
            width={64}
            domain={[0, empty ? maxFloor : "auto"]}
        />,
    ];
}

const cursor = { stroke: "var(--color-line-strong)", strokeWidth: 1 };

function compactCount(value: number): string {
    return new Intl.NumberFormat("en-US", { notation: "compact" }).format(value);
}

export function TrafficChart({ points, range }: ChartProps) {
    const empty = !hasAny(points, ["requests"]);
    const content = tooltip((point) => (
        <TooltipBox
            time={formatPointTime(point.t)}
            rows={[{ name: "Requests", color: BLUE, value: formatCount(point.requests) }]}
        />
    ));

    return (
        <ChartFrame title="Requests" empty={empty} emptyText="No requests in this range">
            <ResponsiveContainer width="100%" height={HEIGHT}>
                <AreaChart data={points} margin={MARGIN}>
                    {axes(points, range, compactCount, 4, empty)}
                    <Tooltip content={content} cursor={cursor} isAnimationActive={false} />
                    <Area
                        type="linear"
                        dataKey="requests"
                        name="Requests"
                        stroke={BLUE}
                        strokeWidth={1.5}
                        fill={BLUE}
                        fillOpacity="var(--chart-area-opacity)"
                        isAnimationActive={false}
                        activeDot={{ r: 3, strokeWidth: 0 }}
                    />
                </AreaChart>
            </ResponsiveContainer>
        </ChartFrame>
    );
}

export function ErrorsChart({ points, range }: ChartProps) {
    const empty = !hasAny(points, ["errors"]);
    const data = points.map((point) => ({ ...point, rate: errorRate(point) }));
    const content = tooltip((point) => (
        <TooltipBox
            time={formatPointTime(point.t)}
            rows={
                point.requests === 0
                    ? []
                    : [
                          {
                              name: "5xx rate",
                              color: CRITICAL,
                              value: formatPercent(errorRate(point)),
                          },
                      ]
            }
            note={
                point.requests === 0
                    ? "No requests"
                    : `${formatCount(point.errors)} of ${formatCount(point.requests)} requests`
            }
        />
    ));

    return (
        <ChartFrame title="5xx error rate" empty={empty} emptyText="No 5xx errors in this range">
            <ResponsiveContainer width="100%" height={HEIGHT}>
                <AreaChart data={data} margin={MARGIN}>
                    {axes(points, range, (value) => formatPercent(value), 0.01, empty)}
                    <Tooltip content={content} cursor={cursor} isAnimationActive={false} />
                    <Area
                        type="linear"
                        dataKey="rate"
                        name="5xx rate"
                        stroke={CRITICAL}
                        strokeWidth={1.5}
                        fill={CRITICAL}
                        fillOpacity="var(--chart-area-opacity)"
                        isAnimationActive={false}
                        activeDot={{ r: 3, strokeWidth: 0 }}
                    />
                </AreaChart>
            </ResponsiveContainer>
        </ChartFrame>
    );
}

const LATENCY: Series[] = [
    { name: "p50", color: BLUE },
    { name: "p95", color: AMBER },
];

function lonely(points: SeriesPoint[], index: number): boolean {
    const quiet = (at: number) => (points[at]?.requests ?? 0) === 0;
    return !quiet(index) && quiet(index - 1) && quiet(index + 1);
}

export function LatencyChart({ points, range }: ChartProps) {
    const empty = !hasAny(points, ["p50", "p95"]);
    const data = points.map((point) =>
        point.requests === 0 ? { ...point, p50: null, p95: null } : point,
    );
    const content = tooltip((point) => (
        <TooltipBox
            time={formatPointTime(point.t)}
            rows={
                point.requests === 0
                    ? []
                    : [
                          { name: "p95", color: AMBER, value: formatMs(point.p95) },
                          { name: "p50", color: BLUE, value: formatMs(point.p50) },
                      ]
            }
            note={point.requests === 0 ? "No requests" : undefined}
        />
    ));

    return (
        <ChartFrame
            title="Latency"
            legend={LATENCY}
            empty={empty}
            emptyText="No requests in this range"
        >
            <ResponsiveContainer width="100%" height={HEIGHT}>
                <LineChart data={data} margin={MARGIN}>
                    {axes(points, range, formatMs, 10, empty)}
                    <Tooltip content={content} cursor={cursor} isAnimationActive={false} />
                    {LATENCY.map((series) => (
                        <Line
                            key={series.name}
                            type="linear"
                            dataKey={series.name}
                            name={series.name}
                            stroke={series.color}
                            strokeWidth={1.5}
                            dot={({
                                cx,
                                cy,
                                index,
                            }: {
                                cx?: number;
                                cy?: number;
                                index?: number;
                            }) =>
                                index !== undefined &&
                                lonely(points, index) &&
                                cx !== undefined &&
                                cy !== undefined ? (
                                    <circle key={index} cx={cx} cy={cy} r={2} fill={series.color} />
                                ) : (
                                    <g key={index} />
                                )
                            }
                            isAnimationActive={false}
                            activeDot={{ r: 3, strokeWidth: 0 }}
                        />
                    ))}
                </LineChart>
            </ResponsiveContainer>
        </ChartFrame>
    );
}

function busiestText(points: IssuePoint[]): string | undefined {
    const busiest = points.reduce<IssuePoint | undefined>(
        (best, point) => (point.count > (best?.count ?? 0) ? point : best),
        undefined,
    );

    return busiest === undefined
        ? undefined
        : `Busiest point: ${formatCount(busiest.count)} at ${formatPointTime(busiest.t)}.`;
}

export function OccurrencesChart({ points, range }: { points: IssuePoint[]; range: Range }) {
    const total = points.reduce((sum, point) => sum + point.count, 0);
    const content = tooltip<IssuePoint>((point) => (
        <TooltipBox
            time={formatPointTime(point.t)}
            rows={[{ name: "Errors", color: CRITICAL, value: formatCount(point.count) }]}
        />
    ));

    return (
        <ChartFrame
            title={`Errors over time, ${RANGE_NAMES[range].toLowerCase()}`}
            empty={total === 0}
            emptyText="No errors in this range"
            summary={busiestText(points)}
        >
            <ResponsiveContainer width="100%" height={HEIGHT}>
                <BarChart data={points} margin={MARGIN}>
                    {axes(points, range, compactCount, 4, total === 0, false)}
                    <Tooltip
                        content={content}
                        cursor={{ fill: "var(--color-surface)" }}
                        isAnimationActive={false}
                    />
                    <Bar
                        dataKey="count"
                        name="Errors"
                        fill={CRITICAL}
                        minPointSize={(value) => (Number(value) > 0 ? 2 : 0)}
                        isAnimationActive={false}
                    />
                </BarChart>
            </ResponsiveContainer>
        </ChartFrame>
    );
}
