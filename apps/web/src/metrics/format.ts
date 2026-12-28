import { RANGES } from "../api/metrics.ts";
import type { Range } from "../api/metrics.ts";

export const DEFAULT_RANGE: Range = "24h";

export const RANGE_NAMES: Record<Range, string> = {
    "1h": "Last hour",
    "24h": "Last 24 hours",
    "7d": "Last 7 days",
    "30d": "Last 30 days",
};

export function parseRange(value: string | null): Range {
    return RANGES.find((range) => range === value) ?? DEFAULT_RANGE;
}

export function formatCount(value: number): string {
    return new Intl.NumberFormat("en-US").format(value);
}

export function formatPercent(rate: number): string {
    const percent = rate * 100;

    return `${percent.toFixed(percent > 0 && percent < 1 ? 2 : 1)}%`;
}

export function formatMs(value: number): string {
    if (value >= 1000) {
        const seconds = value / 1000;
        return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
    }

    return `${value < 10 ? Number(value.toFixed(1)) : Math.round(value)} ms`;
}

export type DeltaTone = "good" | "bad" | "neutral";

export type Delta = { label: string; tone: DeltaTone };

// more traffic is neither good nor bad, a higher error rate or latency is bad
export function delta(current: number, previous: number, higherIsBad: boolean): Delta {
    const difference = current - previous;
    const tone: DeltaTone =
        difference === 0 || !higherIsBad ? "neutral" : difference > 0 ? "bad" : "good";

    if (previous === 0) {
        return { label: current === 0 ? "No change" : "New", tone: "neutral" };
    }

    const percent = Math.abs((difference / previous) * 100);
    const size = percent.toFixed(percent < 10 ? 1 : 0);
    if (size === "0.0") return { label: "0.0%", tone: "neutral" };

    return { label: `${difference > 0 ? "+" : "-"}${size}%`, tone };
}
