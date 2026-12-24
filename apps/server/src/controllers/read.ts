import type { RequestHandler } from "express";

import { authenticatedProjectId } from "../middleware/require-read-key.ts";
import * as alerts from "../services/alert-settings.ts";
import * as deploys from "../services/deploys.ts";
import * as metrics from "../services/metrics.ts";
import * as issues from "../services/project-issues.ts";
import { listSchema } from "./issues.ts";
import { rangeSchema, routeSchema } from "./metrics.ts";

export const getOverview: RequestHandler = async (req, res) => {
    const { range } = rangeSchema.parse(req.query);
    const overview = await metrics.readOverview(authenticatedProjectId(req), range);
    res.status(200).json(overview);
};

export const listIssues: RequestHandler = async (req, res) => {
    const { range, status } = listSchema.parse(req.query);
    const list = await issues.readIssues(authenticatedProjectId(req), status, range);
    res.status(200).json(list);
};

export const getIssue: RequestHandler<{ issueId: string }> = async (req, res) => {
    const { range } = rangeSchema.parse(req.query);
    const issue = await issues.readIssue(authenticatedProjectId(req), req.params.issueId, range);
    res.status(200).json(issue);
};

export const listRouteStats: RequestHandler = async (req, res) => {
    const { range } = rangeSchema.parse(req.query);
    const stats = await metrics.readRouteStats(authenticatedProjectId(req), range);
    res.status(200).json(stats);
};

export const getRouteDetail: RequestHandler = async (req, res) => {
    const { range, method, route } = routeSchema.parse(req.query);
    const detail = await metrics.readRouteDetail(
        authenticatedProjectId(req),
        { method, route },
        range,
    );
    res.status(200).json(detail);
};

export const listDeploys: RequestHandler = async (req, res) => {
    res.status(200).json(await deploys.readDeploys(authenticatedProjectId(req)));
};

export const listAlerts: RequestHandler = async (req, res) => {
    res.status(200).json(await alerts.readAlerts(authenticatedProjectId(req)));
};
