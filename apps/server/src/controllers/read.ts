import type { RequestHandler } from "express";

import { authenticatedProjectId } from "../middleware/require-read-key.ts";
import * as metrics from "../services/metrics.ts";
import { rangeSchema } from "./metrics.ts";

export const getOverview: RequestHandler = async (req, res) => {
    const { range } = rangeSchema.parse(req.query);
    const overview = await metrics.readOverview(authenticatedProjectId(req), range);
    res.status(200).json(overview);
};
