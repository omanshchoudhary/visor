import { cx } from "@visorhq/ui";

import type { IssueSummary } from "../api/issues.ts";
import { formatPointTime } from "../metrics/chart-format.ts";
import { trendText } from "../metrics/issues.ts";
import { timeAgo } from "./activity-format.ts";

export function TimeAgo({ at, now }: { at: string; now: number }) {
    return (
        <time dateTime={at} title={formatPointTime(at)} className="whitespace-nowrap">
            {timeAgo(at, now)}
        </time>
    );
}

export function StatusBadge({ issue }: { issue: Pick<IssueSummary, "status" | "regressed"> }) {
    const [text, tone] =
        issue.status === "resolved"
            ? ["Resolved", "border-good text-good"]
            : issue.regressed
              ? ["Came back", "border-critical text-critical"]
              : ["Open", "border-line-strong text-fg-2"];

    return (
        <span className={cx("inline-flex w-fit shrink-0 border px-2 py-0.5 text-xs", tone)}>
            {text}
        </span>
    );
}

const BAR = 4;
const GAP = 1;
const TALL = 28;

export function TrendBars({ trend }: { trend: number[] }) {
    const most = Math.max(...trend, 1);
    const width = trend.length * (BAR + GAP) - GAP;
    const text = trendText(trend);

    return (
        <svg
            role="img"
            aria-label={text}
            width={width}
            height={TALL}
            viewBox={`0 0 ${width} ${TALL}`}
            className="shrink-0"
        >
            <title>{text}</title>
            {trend.map((count, index) => {
                const height = count === 0 ? 1 : Math.max(3, (count / most) * TALL);

                return (
                    <rect
                        key={index}
                        x={index * (BAR + GAP)}
                        y={TALL - height}
                        width={BAR}
                        height={height}
                        className={count === 0 ? "fill-line-strong" : "fill-critical"}
                    />
                );
            })}
        </svg>
    );
}
