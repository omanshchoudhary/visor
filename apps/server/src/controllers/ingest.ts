import type { RequestHandler } from "express";
import { z } from "zod";

import { EVENT_CONTRACT_VERSION } from "@visorhq/contract";

import { HttpError } from "../errors.ts";
import { bearerToken } from "../http.ts";
import { storeBatch } from "../services/ingest.ts";

const MAX_BATCH_SIZE = 500;
const MAX_INT32 = 2_147_483_647;

const eventSchema = z.object({
    id: z.uuid(),
    route: z.string().min(1),
    method: z.string().min(1),
    statusCode: z.number().int().min(100).max(599),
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
    route: z.string().min(1).max(500),
    method: z.string().min(1).max(32),
    type: z.string().min(1).max(200),
    message: z.string().max(2000),
    stack: z.string().max(32_000),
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
