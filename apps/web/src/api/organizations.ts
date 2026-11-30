import { api } from "./client.ts";

export type Role = "ADMIN" | "MEMBER" | "VIEWER";

export type Organization = {
    id: string;
    name: string;
    role: Role;
    createdAt: string;
};

export type Member = {
    userId: string;
    email: string;
    name: string;
    role: Role;
    createdAt: string;
};

export type Invite = {
    id: string;
    email: string;
    role: Role;
    expiresAt: string;
    acceptedAt: string | null;
    createdAt: string;
};

export function listOrganizations(): Promise<Organization[]> {
    return api.get<Organization[]>("/orgs");
}

export function createOrganization(name: string): Promise<Organization> {
    return api.post<Organization>("/orgs", { name });
}

export function getOrganization(organizationId: string): Promise<Organization> {
    return api.get<Organization>(`/orgs/${organizationId}`);
}

export function listMembers(organizationId: string): Promise<Member[]> {
    return api.get<Member[]>(`/orgs/${organizationId}/members`);
}

export function listInvites(organizationId: string): Promise<Invite[]> {
    return api.get<Invite[]>(`/orgs/${organizationId}/invites`);
}

export function createInvite(organizationId: string, email: string, role: Role): Promise<Invite> {
    return api.post<Invite>(`/orgs/${organizationId}/invites`, { email, role });
}

export function revokeInvite(organizationId: string, inviteId: string): Promise<void> {
    return api.delete<void>(`/orgs/${organizationId}/invites/${inviteId}`);
}
