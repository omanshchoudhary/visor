import { cx } from "@visorhq/ui";

import type { RouteDetail } from "../api/metrics.ts";
import { formatCount, formatPercent } from "../metrics/format.ts";
import { statusShares } from "../metrics/route-table.ts";
import type { StatusShare } from "../metrics/route-table.ts";

const LOOK: Record<StatusShare["status"], { name: string; fill: string; text: string }> = {
    success: { name: "Success", fill: "bg-good", text: "text-good" },
    "4xx": { name: "Client errors", fill: "bg-warning", text: "text-warning" },
    "5xx": { name: "Server errors", fill: "bg-critical", text: "text-critical" },
};

const CODES: Record<StatusShare["status"], string> = {
    success: "< 400",
    "4xx": "4xx",
    "5xx": "5xx",
};

export function RouteStatusBreakdown({ statuses }: { statuses: RouteDetail["statuses"] }) {
    const shares = statusShares(statuses);
    const visible = shares.filter((entry) => entry.count > 0);

    return (
        <div className="flex flex-col gap-5">
            <div className="flex h-3 w-full gap-0.5 bg-surface" aria-hidden="true">
                {visible.map((entry) => (
                    <span
                        key={entry.status}
                        className={LOOK[entry.status].fill}
                        style={{ width: `${entry.share * 100}%`, minWidth: 3 }}
                    />
                ))}
            </div>
            <ul className="flex flex-col border-t border-line">
                {shares.map((entry) => (
                    <li
                        key={entry.status}
                        className="flex items-center justify-between gap-4 border-b border-line py-3"
                    >
                        <span className="flex min-w-0 items-center gap-2.5 text-[13px] text-fg-2">
                            <span
                                className={cx("size-2 shrink-0", LOOK[entry.status].fill)}
                                aria-hidden="true"
                            />
                            {LOOK[entry.status].name}
                            <span className="text-muted">{CODES[entry.status]}</span>
                        </span>
                        <span className="flex items-baseline gap-4 tabular-nums">
                            <span className="text-sm text-fg">{formatCount(entry.count)}</span>
                            <span
                                className={cx(
                                    "w-14 text-right text-xs",
                                    entry.status !== "success" && entry.count > 0
                                        ? LOOK[entry.status].text
                                        : "text-muted",
                                )}
                            >
                                {formatPercent(entry.share)}
                            </span>
                        </span>
                    </li>
                ))}
            </ul>
        </div>
    );
}
