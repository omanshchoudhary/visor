import type { RequestHandler } from "express";
import { z } from "zod";

import { authenticatedUserId } from "../middleware/require-auth.ts";
import * as alerts from "../services/alert-settings.ts";

type ProjectParams = {
    organizationId: string;
    projectId: string;
};

type RuleParams = ProjectParams & {
    kind: string;
};

const kindSchema = z.enum(["ERROR_RATE", "SLOW", "NEW_ISSUE", "REGRESSION"]);

const switchSchema = z.strictObject({
    enabled: z.boolean(),
});

const windowMinutes = z.int().min(1).max(60).optional();

const ruleSchemas = {
    ERROR_RATE: z.strictObject({
        enabled: z.boolean().optional(),
        threshold: z.number().min(0.001).max(0.99).optional(),
        windowMinutes,
    }),
    SLOW: z.strictObject({
        enabled: z.boolean().optional(),
        threshold: z.number().min(1).max(60_000).optional(),
        windowMinutes,
    }),
    NEW_ISSUE: switchSchema,
    REGRESSION: switchSchema,
};

const slackSchema = z.object({
    url: z.string().trim().max(300),
});

const emailSchema = z.object({
    subscribed: z.boolean(),
});

const testSchema = z.object({
    channel: z.enum(["SLACK", "EMAIL"]),
});

export const getAlertSettings: RequestHandler<ProjectParams> = async (req, res) => {
    const settings = await alerts.getAlertSettings(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
    );
    res.status(200).json(settings);
};

export const listAlerts: RequestHandler<ProjectParams> = async (req, res) => {
    const list = await alerts.listAlerts(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
    );
    res.status(200).json(list);
};

export const updateRule: RequestHandler<RuleParams> = async (req, res) => {
    const kind = kindSchema.parse(req.params.kind);
    const body = ruleSchemas[kind].parse(req.body);
    await alerts.updateRule(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
        kind,
        body,
    );
    res.status(204).send();
};

export const connectSlack: RequestHandler<ProjectParams> = async (req, res) => {
    const { url } = slackSchema.parse(req.body);
    await alerts.connectSlack(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
        url,
    );
    res.status(204).send();
};

export const disconnectSlack: RequestHandler<ProjectParams> = async (req, res) => {
    await alerts.disconnectSlack(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
    );
    res.status(204).send();
};

export const setEmailAlerts: RequestHandler<ProjectParams> = async (req, res) => {
    const { subscribed } = emailSchema.parse(req.body);
    await alerts.setEmailAlerts(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
        subscribed,
    );
    res.status(204).send();
};

export const sendTestAlert: RequestHandler<ProjectParams> = async (req, res) => {
    const { channel } = testSchema.parse(req.body);
    await alerts.sendTestAlert(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.projectId,
        channel,
    );
    res.status(204).send();
};
