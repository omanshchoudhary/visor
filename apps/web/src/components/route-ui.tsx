import type { ReactNode } from "react";

import { Label, cx } from "@visorhq/ui";

export function RouteTile({
    label,
    value,
    tone,
}: {
    label: string;
    value: string;
    tone?: "warning" | "critical";
}) {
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
        </div>
    );
}

export function RoutePanel({
    title,
    note,
    className,
    children,
}: {
    title: string;
    note?: string;
    className?: string;
    children: ReactNode;
}) {
    return (
        <section className={cx("flex min-w-0 flex-col border border-line bg-panel", className)}>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3">
                <Label>{title}</Label>
                {note === undefined ? null : <span className="text-xs text-muted">{note}</span>}
            </div>
            <div className="min-w-0 px-5 py-5">{children}</div>
        </section>
    );
}
