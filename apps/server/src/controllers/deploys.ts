import type { RequestHandler } from "express";
import { z } from "zod";

import { HttpError } from "../errors.ts";
import { bearerToken } from "../http.ts";
import { authenticatedUserId } from "../middleware/require-auth.ts";
import * as deploys from "../services/deploys.ts";
import { RANGES } from "../services/metrics.ts";
import { nameSchema } from "../validation.ts";

type ProjectParams = {
    organizationId: string;
    projectId: string;
};

const deploySchema = z.object({
    version: nameSchema,
    // http only, because the dashboard turns it into a link
    url: z
        .url({ protocol: /^https?$/ })
        .max(500)
        .transform((value) => new URL(value).href)
        .optional(),
});

const marksSchema = z.object({
    range: z.enum(RANGES).default("24h"),
});

export const recordDeploy: RequestHandler = async (req, res) => {
    const key = bearerToken(req.headers.authorization);

    if (!key) {
        throw new HttpError(401, "Invalid api key");
    }

    const body = deploySchema.parse(req.body);
    const { deploy, created } = await deploys.recordDeploy(key, body);
    res.status(created ? 201 : 200).json(deploy);
};

export const listDeploys: RequestHandler<ProjectParams> = async (req, res) => {
    const list = await deploys.listDeploys(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
    );
    res.status(200).json(list);
};

export const listDeployMarks: RequestHandler<ProjectParams> = async (req, res) => {
    const { range } = marksSchema.parse(req.query);
    const marks = await deploys.listDeployMarks(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
        range,
    );
    res.status(200).json(marks);
};
