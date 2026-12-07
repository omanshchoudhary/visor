import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import type { RouteDetail } from "../api/metrics.ts";
import { formatCount, formatPercent } from "../metrics/format.ts";
import { latencyBands } from "../metrics/route-table.ts";
import type { Band } from "../metrics/route-table.ts";

const AXIS_TICK = { fill: "var(--color-muted)", fontSize: 11, fontFamily: "var(--font-mono)" };

type TooltipProps = {
    active?: boolean;
    payload?: { payload: Band }[];
    total: number;
};

function BandTooltip({ active, payload, total }: TooltipProps) {
    const band = payload?.[0]?.payload;

    if (!active || band === undefined) return null;

    return (
        <div className="flex flex-col gap-1 min-w-[150px] border border-line-strong bg-surface px-3 py-2.5 text-xs">
            <span className="text-muted">{band.range}</span>
            <span className="text-fg">
                {formatCount(band.count)} requests ·{" "}
                {formatPercent(total === 0 ? 0 : band.count / total)}
            </span>
        </div>
    );
}

export function RouteLatencyHistogram({ buckets }: { buckets: RouteDetail["latencyBuckets"] }) {
    const bands = latencyBands(buckets);
    const total = bands.reduce((sum, band) => sum + band.count, 0);

    if (bands.length === 0) {
        return <p className="text-[13px] text-fg-2">No requests in this range.</p>;
    }

    return (
        <figure className="flex flex-col gap-3">
            <div className="h-[220px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={bands} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
                        <CartesianGrid vertical={false} stroke="var(--color-line)" />
                        <XAxis
                            dataKey="label"
                            tick={AXIS_TICK}
                            tickLine={false}
                            axisLine={{ stroke: "var(--color-line-strong)" }}
                            interval="preserveStartEnd"
                            minTickGap={12}
                        />
                        <YAxis
                            tick={AXIS_TICK}
                            tickLine={false}
                            axisLine={false}
                            width={48}
                            allowDecimals={false}
                            tickFormatter={(value: number) => formatCount(value)}
                        />
                        <Tooltip
                            cursor={{ fill: "var(--color-surface-2)" }}
                            content={<BandTooltip total={total} />}
                            isAnimationActive={false}
                        />
                        <Bar
                            dataKey="count"
                            fill="var(--color-series-amber)"
                            isAnimationActive={false}
                            maxBarSize={48}
                        />
                    </BarChart>
                </ResponsiveContainer>
            </div>
            <table className="sr-only">
                <caption>Latency distribution</caption>
                <thead>
                    <tr>
                        <th scope="col">Band</th>
                        <th scope="col">Requests</th>
                    </tr>
                </thead>
                <tbody>
                    {bands.map((band) => (
                        <tr key={band.label}>
                            <td>{band.range}</td>
                            <td>{formatCount(band.count)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <figcaption className="text-xs text-muted">
                Each bar counts requests that finished within that band. Bands double in width.
            </figcaption>
        </figure>
    );
}
