import type { Request, RequestHandler } from "express";

import { HttpError } from "../errors.ts";
import { bearerToken } from "../http.ts";
import { authenticateApiKey, markKeyUsed } from "../services/access.ts";
import { readRateLimiter } from "../services/rate-limit.ts";

export function authenticatedProjectId(req: Pick<Request, "projectId">): string {
    if (!req.projectId) {
        throw new HttpError(401, "Invalid api key");
    }
    return req.projectId;
}

export const requireReadKey: RequestHandler = async (req, _res, next) => {
    const key = bearerToken(req.headers.authorization);
    if (!key) {
        throw new HttpError(401, "Invalid api key");
    }

    const apiKey = await authenticateApiKey(key, "READ");
    readRateLimiter.consume(apiKey.apiKeyId, 1);
    await markKeyUsed(apiKey, Date.now());
    req.projectId = apiKey.projectId;
    next();
};
