import type { RequestHandler } from "express";
import { z } from "zod";

import { EVENT_CONTRACT_VERSION } from "@visorhq/contract";

import { HttpError } from "../errors.ts";
import { bearerToken } from "../http.ts";
import { storeBatch } from "../services/ingest.ts";
import { storableText } from "../validation.ts";

const MAX_BATCH_SIZE = 500;
const MAX_INT32 = 2_147_483_647;
// route and method are part of an index, and postgres refuses an index row that is too long
const MAX_ROUTE_LENGTH = 500;
const MAX_METHOD_LENGTH = 32;
const MAX_TYPE_LENGTH = 200;
const MAX_MESSAGE_LENGTH = 2000;
const MAX_STACK_LENGTH = 32_000;

const storable = (maxLength: number) => (value: string) => storableText(value, maxLength);
// app.get("") has an empty path
const storableRoute = (value: string) => storableText(value || "/", MAX_ROUTE_LENGTH);

const eventSchema = z.object({
    id: z.uuid(),
    route: z.string().transform(storableRoute),
    method: z.string().min(1).transform(storable(MAX_METHOD_LENGTH)),
    statusCode: z.number().int().min(100).max(999),
    // a request open for over 35 minutes (sse, long polls) would overflow the column; cap it, don't drop the batch
    durationUs: z
        .number()
        .int()
        .min(0)
        .transform((value) => Math.min(value, MAX_INT32)),
    startedAt: z.number().int().positive(),
});

const MAX_ERRORS = 100;

const errorSchema = z.object({
    id: z.uuid(),
    route: z.string().max(MAX_ROUTE_LENGTH).transform(storableRoute),
    method: z.string().min(1).max(MAX_METHOD_LENGTH).transform(storable(MAX_METHOD_LENGTH)),
    type: z.string().min(1).max(MAX_TYPE_LENGTH).transform(storable(MAX_TYPE_LENGTH)),
    message: z.string().max(MAX_MESSAGE_LENGTH).transform(storable(MAX_MESSAGE_LENGTH)),
    stack: z.string().max(MAX_STACK_LENGTH).transform(storable(MAX_STACK_LENGTH)),
    startedAt: z.number().int().positive(),
});

const batchSchema = z
    .object({
        version: z.literal(EVENT_CONTRACT_VERSION),
        sentAt: z.number().int().positive().optional(), // older sdks never sent it
        events: z.array(eventSchema).max(MAX_BATCH_SIZE),
        errors: z.array(errorSchema).max(MAX_ERRORS).default([]),
    })
    .refine((batch) => batch.events.length + batch.errors.length > 0);

export const ingestEvents: RequestHandler = async (req, res) => {
    const key = bearerToken(req.headers.authorization);

    if (!key) {
        throw new HttpError(401, "Invalid ingest key");
    }

    const body = batchSchema.parse(req.body);
    const result = await storeBatch(key, body.events, body.errors, body.sentAt);

    res.status(202).json(result);
};
