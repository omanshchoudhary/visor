import type { ErrorRequestHandler } from "express";

import { scrubAndCut, type ErrorEvent } from "@visorhq/contract";

import { randomUUID } from "node:crypto";

import { routeTemplate } from "./route.ts";
import { relativeStack } from "./stack.ts";

const MESSAGE_LIMIT = 2000;

type ErrorHandlerOptions = {
    record: (event: ErrorEvent) => void;
    root?: string;
    clock?: { wallClock: () => number };
};

function statusOf(err: object): number | undefined {
    const record = err as { status?: unknown; statusCode?: unknown };
    if (typeof record.status === "number") return record.status;
    if (typeof record.statusCode === "number") return record.statusCode;

    return undefined;
}

function isClientError(err: unknown): boolean {
    if (typeof err !== "object" || err === null) return false;

    const status = statusOf(err);

    return status !== undefined && status >= 400 && status <= 499;
}

function stringOf(value: unknown): string {
    try {
        return String(value);
    } catch {
        return "[unprintable]";
    }
}

function messageOf(value: unknown): string {
    if (value instanceof Error) return scrubAndCut(stringOf(value.message), MESSAGE_LIMIT);

    if (typeof value === "object" && value !== null) {
        try {
            return scrubAndCut(JSON.stringify(value) ?? "[unprintable]", MESSAGE_LIMIT);
        } catch {
            return scrubAndCut(Object.prototype.toString.call(value), MESSAGE_LIMIT);
        }
    }

    return scrubAndCut(stringOf(value), MESSAGE_LIMIT);
}

function typeOf(err: unknown): string {
    if (!(err instanceof Error)) return "NonError";
    if (typeof err.name !== "string") return "Error";

    return scrubAndCut(err.name, 200) || "Error";
}

export function createErrorHandler(options: ErrorHandlerOptions): ErrorRequestHandler {
    const root = options.root ?? process.cwd();
    const clock = options.clock ?? { wallClock: Date.now };

    return (err, req, _res, next) => {
        try {
            if (!isClientError(err)) {
                options.record({
                    id: randomUUID(),
                    route: routeTemplate(req).slice(0, 500),
                    method: req.method.slice(0, 32),
                    type: typeOf(err),
                    message: messageOf(err),
                    stack:
                        err instanceof Error && typeof err.stack === "string"
                            ? relativeStack(err.stack, root)
                            : "",
                    startedAt: clock.wallClock(),
                });
            }
        } catch (cause) {
            void cause;
        }

        next(err);
    };
}
