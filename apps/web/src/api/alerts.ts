import { api } from "./client.ts";

export type AlertKind = "ERROR_RATE" | "SLOW" | "NEW_ISSUE" | "REGRESSION";
export type AlertChannel = "SLACK" | "EMAIL";

export type AlertRule = {
    kind: AlertKind;
    enabled: boolean;
    threshold: number | null;
    windowMinutes: number | null;
    firingSince: string | null;
};

export type AlertSettings = {
    minRequests: number;
    rules: AlertRule[];
    slack: { ending: string; error: string | null; connectedAt: string } | null;
    email: { available: boolean; subscribed: boolean };
};

export type AlertHistoryItem = {
    id: string;
    kind: AlertKind;
    startedAt: string;
    endedAt: string | null;
    value: number | null;
    threshold: number | null;
    windowMinutes: number | null;
    issueCount: number | null;
    issues: { id: string; type: string; message: string; culprit: string }[];
};

export type RuleChange = {
    enabled?: boolean;
    threshold?: number;
    windowMinutes?: number;
};

function base(organizationId: string, projectId: string): string {
    return `/orgs/${organizationId}/projects/${projectId}/alerts`;
}

export function getAlertSettings(organizationId: string, projectId: string) {
    return api.get<AlertSettings>(base(organizationId, projectId));
}

export function listAlerts(organizationId: string, projectId: string) {
    return api.get<AlertHistoryItem[]>(`${base(organizationId, projectId)}/history`);
}

export function updateRule(
    organizationId: string,
    projectId: string,
    kind: AlertKind,
    change: RuleChange,
) {
    return api.patch<void>(`${base(organizationId, projectId)}/rules/${kind}`, change);
}

export function connectSlack(organizationId: string, projectId: string, url: string) {
    return api.post<void>(`${base(organizationId, projectId)}/slack`, { url });
}

export function disconnectSlack(organizationId: string, projectId: string) {
    return api.delete<void>(`${base(organizationId, projectId)}/slack`);
}

export function setEmailAlerts(organizationId: string, projectId: string, subscribed: boolean) {
    return api.patch<void>(`${base(organizationId, projectId)}/email`, { subscribed });
}

export function sendTestAlert(organizationId: string, projectId: string, channel: AlertChannel) {
    return api.post<void>(`${base(organizationId, projectId)}/test`, { channel });
}
