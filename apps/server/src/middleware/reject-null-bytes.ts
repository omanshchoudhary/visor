import type { RequestHandler } from "express";

import { HttpError } from "../errors.ts";

export const rejectNullBytes: RequestHandler = (req, _res, next) => {
    next(req.url.includes("%00") ? new HttpError(400, "Bad request") : undefined);
};
