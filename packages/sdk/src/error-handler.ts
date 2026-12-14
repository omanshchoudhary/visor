import type { ErrorRequestHandler } from "express";

import type { ErrorEvent } from "@visorhq/contract";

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

function messageOf(value: unknown): string {
    if (value instanceof Error) return value.message.slice(0, MESSAGE_LIMIT);

    if (typeof value === "object" && value !== null) {
        try {
            return JSON.stringify(value).slice(0, MESSAGE_LIMIT);
        } catch {
            return Object.prototype.toString.call(value).slice(0, MESSAGE_LIMIT);
        }
    }

    return String(value).slice(0, MESSAGE_LIMIT);
}

function typeOf(err: unknown): string {
    if (!(err instanceof Error)) return "NonError";

    return err.name === "" ? "Error" : err.name;
}

export function createErrorHandler(options: ErrorHandlerOptions): ErrorRequestHandler {
    const root = options.root ?? process.cwd();
    const clock = options.clock ?? { wallClock: Date.now };

    return (err, req, _res, next) => {
        try {
            if (!isClientError(err)) {
                options.record({
                    id: randomUUID(),
                    route: routeTemplate(req),
                    method: req.method,
                    type: typeOf(err),
                    message: messageOf(err),
                    stack: err instanceof Error ? relativeStack(err.stack ?? "", root) : "",
                    startedAt: clock.wallClock(),
                });
            }
        } catch (cause) {
            void cause;
        }

        next(err);
    };
}
