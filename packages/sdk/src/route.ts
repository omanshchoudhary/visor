import type { Request } from "express";

export const UNMATCHED_ROUTE = "unmatched";

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const LIVE_VALUES = [
    /^\d+$/,
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
    /@|%40/,
    /^(?=.*\d)[A-Za-z0-9_-]{16,}$/,
];

function maskLiveSegments(base: string): string {
    return base
        .split("/")
        .map((segment) => (LIVE_VALUES.some((live) => live.test(segment)) ? ":param" : segment))
        .join("/");
}

function replaceParamSegment(base: string, raw: string, name: string): string {
    if (!raw) return base;

    const encoded = encodeURIComponent(raw);
    const candidates = encoded !== raw ? [encoded, raw] : [raw];

    for (const candidate of candidates) {
        const pattern = new RegExp(`(^|/)${escapeRegExp(candidate)}(?=/|$)`);
        if (pattern.test(base)) {
            return base.replace(pattern, `$1:${name}`);
        }
    }

    return base;
}

// route template (/users/:id), not the live path (/users/42). unmatched requests share one bucket
export function routeTemplate(req: Request): string {
    const route = req.route as { path?: unknown } | undefined;

    if (route?.path === undefined) {
        return UNMATCHED_ROUTE;
    }

    // baseUrl carries live values, params maps them back to their names
    let base = req.baseUrl ?? "";
    if (base.length > 0 && req.params) {
        for (const [name, value] of Object.entries(req.params)) {
            if (typeof value === "string") {
                base = replaceParamSegment(base, value, name);
            } else if (Array.isArray(value) && value.length > 0) {
                base = replaceParamSegment(base, value.join("/"), name);
            }
        }
    }

    base = maskLiveSegments(base);

    const routePath =
        typeof route.path === "string"
            ? route.path
            : Array.isArray(route.path)
              ? typeof route.path[0] === "string"
                  ? route.path[0]
                  : ""
              : route.path instanceof RegExp
                ? route.path.source
                : "";

    const joined = `${base}${routePath}`.replace(/\/+/g, "/");

    return joined.length > 1 ? joined.replace(/\/$/, "") : joined;
}
