import type { Request } from "express";

export const UNMATCHED_ROUTE = "unmatched";

type Match = { route: unknown; baseUrl: string; params: Request["params"] };

const matches = new WeakMap<object, Match>();

const WATCHED_ROUTE: PropertyDescriptor & ThisType<Request> = {
    configurable: true,
    enumerable: true,
    get() {
        return matches.get(this)?.route;
    },
    set(route: unknown) {
        matches.set(this, { route, baseUrl: this.baseUrl, params: this.params });
    },
};

// a router puts baseUrl and params back before an error is handled, so keep what the route saw
export function watchRoute(req: Request): void {
    const route: unknown = req.route;
    Object.defineProperty(req, "route", WATCHED_ROUTE);
    if (route !== undefined) req.route = route;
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

function decoded(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

function replaceParamSegment(base: string, raw: string | string[], name: string): string {
    if (raw.length === 0) return base;

    const segments = base.split("/");
    const candidates = typeof raw === "string" ? [[raw], raw.split("/")] : [raw];

    for (const candidate of candidates) {
        const start = segments.findIndex((_, index) =>
            candidate.every((part, offset) => decoded(segments[index + offset] ?? "") === part),
        );
        if (start !== -1) {
            segments.splice(start, candidate.length, `:${name}`);
            return segments.join("/");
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

    const { baseUrl, params } = matches.get(req) ?? req;

    // baseUrl carries live values, params maps them back to their names
    let base = baseUrl ?? "";
    if (base.length > 0 && params) {
        for (const [name, value] of Object.entries(params)) {
            if (typeof value === "string" || Array.isArray(value)) {
                base = replaceParamSegment(base, value, name);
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
