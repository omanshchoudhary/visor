import type { RequestHandler } from "express";
import { z } from "zod";

import { authenticatedUserId } from "../middleware/require-auth.ts";
import { RANGES } from "../services/metrics.ts";
import * as issues from "../services/project-issues.ts";

type ProjectParams = {
    organizationId: string;
    projectId: string;
};

type IssueParams = ProjectParams & {
    issueId: string;
};

const rangeSchema = z.object({
    range: z.enum(RANGES).default("24h"),
});

export const listSchema = rangeSchema.extend({
    status: z.enum(["open", "resolved"]).default("open"),
});

const updateSchema = z.object({
    status: z.enum(["open", "resolved"]),
});

export const listIssues: RequestHandler<ProjectParams> = async (req, res) => {
    const { range, status } = listSchema.parse(req.query);
    const list = await issues.listIssues(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
        status,
        range,
    );
    res.status(200).json(list);
};

export const getIssue: RequestHandler<IssueParams> = async (req, res) => {
    const { range } = rangeSchema.parse(req.query);
    const issue = await issues.getIssue(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
        req.params.issueId,
        range,
    );
    res.status(200).json(issue);
};

export const updateIssue: RequestHandler<IssueParams> = async (req, res) => {
    const { status } = updateSchema.parse(req.body);
    const issue = await issues.setIssueStatus(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
        req.params.issueId,
        status,
    );
    res.status(200).json(issue);
};
