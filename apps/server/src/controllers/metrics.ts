import type { RequestHandler } from "express";
import { z } from "zod";

import { authenticatedUserId } from "../middleware/require-auth.ts";
import * as metrics from "../services/metrics.ts";

type ProjectParams = {
    organizationId: string;
    projectId: string;
};

export const rangeSchema = z.object({
    range: z.enum(metrics.RANGES).default("24h"),
});

export const routeSchema = rangeSchema.extend({
    method: z.string().min(1),
    route: z.string().min(1),
});

export const getOverview: RequestHandler<ProjectParams> = async (req, res) => {
    const { range } = rangeSchema.parse(req.query);
    const overview = await metrics.getOverview(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
        range,
    );
    res.status(200).json(overview);
};

export const getSeries: RequestHandler<ProjectParams> = async (req, res) => {
    const { range } = rangeSchema.parse(req.query);
    const series = await metrics.getSeries(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
        range,
    );
    res.status(200).json(series);
};

export const listRouteStats: RequestHandler<ProjectParams> = async (req, res) => {
    const { range } = rangeSchema.parse(req.query);
    const routes = await metrics.listRouteStats(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
        range,
    );
    res.status(200).json(routes);
};

export const getRouteDetail: RequestHandler<ProjectParams> = async (req, res) => {
    const { range, method, route } = routeSchema.parse(req.query);
    const detail = await metrics.getRouteDetail(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
        { method, route },
        range,
    );
    res.status(200).json(detail);
};
