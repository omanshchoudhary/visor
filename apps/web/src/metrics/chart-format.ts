import type { Range, SeriesPoint } from "../api/metrics.ts";

const SHORT_RANGES: Range[] = ["1h", "24h"];

const HOURS_BETWEEN_TICKS = 3;

function localClock(t: string, timeZone?: string): { hour: number; minute: number } {
    const parts = new Intl.DateTimeFormat("en-US", {
        hour: "numeric",
        minute: "numeric",
        hourCycle: "h23",
        timeZone,
    }).formatToParts(new Date(t));
    const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);

    return { hour: value("hour"), minute: value("minute") };
}

function formatDay(t: string, timeZone?: string): string {
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone }).format(
        new Date(t),
    );
}

export function formatTick(t: string, range: Range, timeZone?: string): string {
    if (!SHORT_RANGES.includes(range)) return formatDay(t, timeZone);

    // midnight names the day, so a 24h chart never shows two 10:00s without a date
    if (
        range === "24h" &&
        localClock(t, timeZone).hour === 0 &&
        localClock(t, timeZone).minute === 0
    ) {
        return formatDay(t, timeZone);
    }

    return new Intl.DateTimeFormat("en-US", {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZone,
    }).format(new Date(t));
}

export function formatPointTime(t: string, timeZone?: string): string {
    return new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZone,
    }).format(new Date(t));
}

export function errorRate(point: Pick<SeriesPoint, "requests" | "errors">): number {
    return point.requests === 0 ? 0 : point.errors / point.requests;
}

export function hasAny(points: SeriesPoint[], keys: (keyof Omit<SeriesPoint, "t">)[]): boolean {
    return points.some((point) => keys.some((key) => point[key] > 0));
}

export type ChartPoint = SeriesPoint & { counting?: boolean };

const MOST_MISSING = 10;

function startOf(point: { t: string }): number {
    return new Date(point.t).getTime();
}

function stillCounting(at: number): ChartPoint {
    return {
        t: new Date(at).toISOString(),
        requests: 0,
        errors: 0,
        p50: 0,
        p95: 0,
        counting: true,
    };
}

// the server leaves out the buckets it is still adding up
export function chartPoints(points: SeriesPoint[], now: number): ChartPoint[] {
    const [first, second] = points;
    const last = points.at(-1);
    if (first === undefined || second === undefined || last === undefined) return points;

    const step = startOf(second) - startOf(first);
    const missing = Math.max(0, Math.floor((now - startOf(last)) / step));
    // capped, because the visitor's clock can be wrong
    const added = missing > MOST_MISSING ? 0 : missing;

    return [
        ...points,
        ...Array.from({ length: added }, (_, index) =>
            stillCounting(startOf(last) + (index + 1) * step),
        ),
    ];
}

export function dayTicks(
    points: { t: string }[],
    range: Range,
    timeZone?: string,
): string[] | undefined {
    if (range === "1h") return undefined;

    if (range === "24h") {
        return points
            .filter((point) => {
                const { hour, minute } = localClock(point.t, timeZone);
                return minute === 0 && hour % HOURS_BETWEEN_TICKS === 0;
            })
            .map((point) => point.t);
    }

    const ticks: string[] = [];
    let last = "";

    for (const point of points) {
        const day = formatTick(point.t, range, timeZone);
        if (day !== last && last !== "") ticks.push(point.t);
        last = day;
    }

    return ticks;
}
