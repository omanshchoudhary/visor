import { api } from "./client.ts";
import type { DeployMark } from "./deploys.ts";
import type { Range } from "./metrics.ts";

export type IssueState = "open" | "resolved";

export type IssueSummary = {
    id: string;
    type: string;
    message: string;
    culprit: string;
    status: IssueState;
    regressed: boolean;
    totalCount: number;
    firstSeenAt: string;
    lastSeenAt: string;
    resolvedAt: string | null;
    regressedAt: string | null;
};

export type IssueListItem = IssueSummary & {
    rangeCount: number;
};

export type IssueListRow = IssueListItem & {
    trend: number[];
};

export type IssueList = {
    openCount: number;
    resolvedCount: number;
    keptDays: number;
    issues: IssueListRow[];
};

export type StackFrame = {
    function: string;
    file: string;
    line: number | null;
    column: number | null;
    app: boolean;
};

export type IssuePoint = { t: string; count: number };

export type Occurrence = {
    id: string;
    method: string;
    route: string;
    startedAt: string;
};

export type IssueDetail = IssueListItem & {
    firstDeploy: DeployMark | null;
    keptDays: number;
    series: IssuePoint[];
    routes: { method: string; route: string; count: number }[];
    latest: (Occurrence & { message: string; stack: StackFrame[] }) | null;
    recent: Occurrence[];
};

function base(organizationId: string, projectId: string): string {
    return `/orgs/${organizationId}/projects/${projectId}/issues`;
}

export function listIssues(
    organizationId: string,
    projectId: string,
    status: IssueState,
    range: Range,
) {
    return api.get<IssueList>(`${base(organizationId, projectId)}?status=${status}&range=${range}`);
}

export function getIssue(organizationId: string, projectId: string, issueId: string, range: Range) {
    return api.get<IssueDetail>(`${base(organizationId, projectId)}/${issueId}?range=${range}`);
}

export function setIssueStatus(
    organizationId: string,
    projectId: string,
    issueId: string,
    status: IssueState,
) {
    return api.patch<IssueSummary>(`${base(organizationId, projectId)}/${issueId}`, { status });
}
