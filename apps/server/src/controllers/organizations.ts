import type { RequestHandler } from "express";
import { z } from "zod";

import { authenticatedUserId } from "../middleware/require-auth.ts";
import * as organizations from "../services/organizations.ts";
import { emailSchema, nameSchema } from "../validation.ts";

type OrganizationParams = {
    organizationId: string;
};

type MemberParams = OrganizationParams & {
    memberUserId: string;
};

type InviteParams = OrganizationParams & {
    inviteId: string;
};

const roleSchema = z.enum(["ADMIN", "MEMBER", "VIEWER"]);
const organizationSchema = z.object({
    name: nameSchema,
});

const createOrganizationSchema = organizationSchema;
const updateOrganizationSchema = organizationSchema;

const updateMemberRoleSchema = z.object({
    role: roleSchema,
});

const createInviteSchema = z.object({
    email: emailSchema,
    role: roleSchema,
});

const acceptInviteSchema = z.object({
    token: z.string().min(1),
});

export const createOrganization: RequestHandler = async (req, res) => {
    const body = createOrganizationSchema.parse(req.body);
    const organization = await organizations.createOrganization(authenticatedUserId(req), body);
    res.status(201).json(organization);
};

export const listOrganizations: RequestHandler = async (req, res) => {
    const list = await organizations.listOrganizations(authenticatedUserId(req));
    res.status(200).json(list);
};

export const getOrganization: RequestHandler<OrganizationParams> = async (req, res) => {
    const organization = await organizations.getOrganization(
        authenticatedUserId(req),
        req.params.organizationId,
    );
    res.status(200).json(organization);
};

export const updateOrganization: RequestHandler<OrganizationParams> = async (req, res) => {
    const body = updateOrganizationSchema.parse(req.body);
    const organization = await organizations.updateOrganization(
        authenticatedUserId(req),
        req.params.organizationId,
        body,
    );
    res.status(200).json(organization);
};

export const deleteOrganization: RequestHandler<OrganizationParams> = async (req, res) => {
    await organizations.deleteOrganization(authenticatedUserId(req), req.params.organizationId);
    res.status(204).send();
};

export const listMembers: RequestHandler<OrganizationParams> = async (req, res) => {
    const members = await organizations.listMembers(
        authenticatedUserId(req),
        req.params.organizationId,
    );
    res.status(200).json(members);
};

export const updateMemberRole: RequestHandler<MemberParams> = async (req, res) => {
    const body = updateMemberRoleSchema.parse(req.body);
    const member = await organizations.updateMemberRole(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.memberUserId,
        body.role,
    );
    res.status(200).json(member);
};

export const removeMember: RequestHandler<MemberParams> = async (req, res) => {
    await organizations.removeMember(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.memberUserId,
    );
    res.status(204).send();
};

export const createInvite: RequestHandler<OrganizationParams> = async (req, res) => {
    const body = createInviteSchema.parse(req.body);
    const invite = await organizations.createInvite(
        authenticatedUserId(req),
        req.params.organizationId,
        body,
    );
    res.status(201).json(invite);
};

export const listInvites: RequestHandler<OrganizationParams> = async (req, res) => {
    const invites = await organizations.listInvites(
        authenticatedUserId(req),
        req.params.organizationId,
    );
    res.status(200).json(invites);
};

export const revokeInvite: RequestHandler<InviteParams> = async (req, res) => {
    await organizations.revokeInvite(
        authenticatedUserId(req),
        req.params.organizationId,
        req.params.inviteId,
    );
    res.status(204).send();
};

export const acceptInvite: RequestHandler = async (req, res) => {
    const body = acceptInviteSchema.parse(req.body);
    const organization = await organizations.acceptInvite(authenticatedUserId(req), body.token);
    res.status(200).json(organization);
};
