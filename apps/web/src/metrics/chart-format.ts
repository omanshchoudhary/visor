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
