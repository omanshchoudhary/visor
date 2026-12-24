import { api } from "./client.ts";
import type { Range, Summary } from "./metrics.ts";

export type DeployMark = {
    version: string;
    url: string | null;
    deployedAt: string;
};

export type DeployProblem = "ERRORS" | "SLOW";

export type DeployReport = DeployMark & {
    id: string;
    before: Summary | null;
    after: Summary | null;
    verdict: "WORSE" | "FINE" | "UNKNOWN";
    problems: DeployProblem[];
    comparedUntil: string | null;
};

function base(organizationId: string, projectId: string): string {
    return `/orgs/${organizationId}/projects/${projectId}/deploys`;
}

export function listDeploys(organizationId: string, projectId: string) {
    return api.get<DeployReport[]>(base(organizationId, projectId));
}

export function listDeployMarks(organizationId: string, projectId: string, range: Range) {
    return api.get<DeployMark[]>(`${base(organizationId, projectId)}/marks?range=${range}`);
}
