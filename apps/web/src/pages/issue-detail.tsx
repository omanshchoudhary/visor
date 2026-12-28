import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Link, useParams } from "react-router";

import { Label } from "@visorhq/ui";

import { listDeployMarks } from "../api/deploys.ts";
import type { DeployMark } from "../api/deploys.ts";
import { getIssue, setIssueStatus } from "../api/issues.ts";
import type { IssueDetail, IssueSummary, StackFrame } from "../api/issues.ts";
import type { Range } from "../api/metrics.ts";
import { getOrganization } from "../api/organizations.ts";
import type { Role } from "../api/organizations.ts";
import { CopyButton } from "../components/copy-button.tsx";
import { VersionLink } from "../components/version-link.tsx";
import { StatusBadge, TimeAgo } from "../components/issue-ui.tsx";
import { OccurrencesChart } from "../components/metric-charts.tsx";
import { RangeChips } from "../components/range-chips.tsx";
import { RoutePanel } from "../components/route-ui.tsx";
import { Spinner } from "../components/spinner.tsx";
import { errorMessage } from "../components/ui.ts";
import { formatPointTime } from "../metrics/chart-format.ts";
import { RANGE_NAMES, formatCount } from "../metrics/format.ts";
import {
    brokeIn,
    countErrors,
    frameLocation,
    groupFrames,
    issuesPath,
    keptNote,
    sharedRoute,
} from "../metrics/issues.ts";
import { routeDetailPath } from "../metrics/route-table.ts";
import { useNow } from "../metrics/use-now.ts";
import { useRange } from "../metrics/use-range.ts";
import { useRefreshing } from "../metrics/use-refreshing.ts";

export function IssueDetailPage() {
    const { organizationId, projectId, issueId } = useParams<{
        organizationId: string;
        projectId: string;
        issueId: string;
    }>();

    if (organizationId === undefined || projectId === undefined || issueId === undefined) {
        return null;
    }

    return (
        <IssueContent
            key={`${organizationId}:${projectId}:${issueId}`}
            organizationId={organizationId}
            projectId={projectId}
            issueId={issueId}
        />
    );
}

type Loaded = IssueDetail & { deploys: DeployMark[] };

type IssueIds = { organizationId: string; projectId: string; issueId: string };

function useRole(organizationId: string): Role | undefined {
    const [role, setRole] = useState<Role | undefined>(undefined);

    useEffect(() => {
        let ignore = false;

        async function load() {
            try {
                const organization = await getOrganization(organizationId);
                if (!ignore) setRole(organization.role);
            } catch {
                if (!ignore) setRole(undefined);
            }
        }

        void load();

        return () => {
            ignore = true;
        };
    }, [organizationId]);

    return role;
}

function IssueContent({ organizationId, projectId, issueId }: IssueIds) {
    const [range, setRange] = useRange();
    const role = useRole(organizationId);
    const [version, setVersion] = useState(0);
    const { data, error, loading } = useRefreshing(`${range}:${version}`, async () => {
        const [detail, deploys] = await Promise.all([
            getIssue(organizationId, projectId, issueId, range),
            listDeployMarks(organizationId, projectId, range),
        ]);

        return { ...detail, deploys };
    });
    const [shown, setShown] = useState<{ data: Loaded; range: Range } | undefined>(undefined);
    const [changed, setChanged] = useState<IssueSummary | undefined>(undefined);

    if (data !== undefined && shown?.data !== data) {
        setShown({ data, range });
        setChanged(undefined);
    }

    const back = (
        <Link
            to={issuesPath(organizationId, projectId, range, "open")}
            className="-my-2 w-fit py-2 text-xs text-fg-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
        >
            ← All open issues
        </Link>
    );

    if (shown === undefined) {
        return (
            <section className="flex flex-col gap-4">
                <h1 className="sr-only">Issue</h1>
                {back}
                {loading || error === undefined ? (
                    <Spinner label="Loading issue..." />
                ) : (
                    <p role="alert" className="text-[13px] text-critical">
                        {errorMessage(error)}
                    </p>
                )}
            </section>
        );
    }

    const issue: Loaded = { ...shown.data, ...changed };

    return (
        <section className="flex min-w-0 flex-col gap-8">
            <div className="flex flex-col gap-4">
                {back}
                <div className="flex min-w-0 flex-col gap-3">
                    <Label>Issue</Label>
                    <h1 className="flex min-w-0 flex-col gap-1.5 text-[22px] leading-snug font-medium">
                        <span className="break-all text-critical">{issue.type}</span>
                        <span className="line-clamp-4 break-words text-fg">
                            {issue.message === "" ? "(no message)" : issue.message}
                        </span>
                    </h1>
                    <FirstDeploy deploy={issue.firstDeploy} />
                </div>
            </div>
            <BrokeAt issue={issue} />
            <StatusBar
                issue={issue}
                role={role}
                onChange={async (status) => {
                    setChanged(await setIssueStatus(organizationId, projectId, issueId, status));
                    setVersion((current) => current + 1);
                }}
            />
            {error === undefined ? null : (
                <p role="alert" className="text-[13px] text-critical">
                    Couldn't refresh. Showing the last numbers we had.
                </p>
            )}
            <LatestError issue={issue} />
            <div className="flex flex-wrap items-center justify-between gap-4">
                <h2 className="text-sm text-fg">How often it happens</h2>
                <RangeChips range={range} onChange={setRange} />
            </div>
            <div
                aria-busy={shown.range !== range}
                className={
                    shown.range === range
                        ? "flex min-w-0 flex-col gap-6"
                        : "flex min-w-0 flex-col gap-6 opacity-50"
                }
            >
                <Frequency
                    issue={issue}
                    range={shown.range}
                    organizationId={organizationId}
                    projectId={projectId}
                />
            </div>
        </section>
    );
}

function FirstDeploy({ deploy }: { deploy: DeployMark | null }) {
    const now = useNow(30_000);
    if (deploy === null) return null;

    return (
        <p className="text-[13px] leading-[1.7] text-fg-2">
            First seen in version <VersionLink deploy={deploy} />, deployed{" "}
            <TimeAgo at={deploy.deployedAt} now={now} />
        </p>
    );
}

function BrokeAt({ issue }: { issue: IssueDetail }) {
    const { latest } = issue;
    const frame = latest?.stack.find((item) => item.app);

    if (latest === null || frame === undefined) {
        return (
            <div className="flex min-w-0 flex-col gap-2 border-l-4 border-line-strong pl-5">
                <h2 className="text-[13px] text-fg-2">Seen at</h2>
                <span className="text-[18px] leading-snug break-all text-fg">{issue.culprit}</span>
            </div>
        );
    }

    const location = frameLocation(frame);

    return (
        <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-6 gap-y-4 border-l-4 border-accent bg-surface py-5 pl-5">
            <div className="flex min-w-0 flex-col gap-2">
                <h2 className="text-[13px] text-fg-2">
                    Broke in your code, in{" "}
                    <span className="break-all text-fg">{brokeIn(frame, latest)}</span>
                </h2>
                <code className="text-[20px] leading-snug font-medium break-all text-accent-text sm:text-[26px]">
                    {location}
                </code>
            </div>
            <div className="-ml-[18px] sm:ml-0">
                <CopyButton text={location} label="Copy location" />
            </div>
        </div>
    );
}

type StatusBarProps = {
    issue: IssueDetail;
    role: Role | undefined;
    onChange: (status: "open" | "resolved") => Promise<void>;
};

function StatusBar({ issue, role, onChange }: StatusBarProps) {
    const now = useNow(30_000);
    const [saving, setSaving] = useState(false);
    const [failure, setFailure] = useState<string | undefined>(undefined);
    const open = issue.status === "open";

    async function change() {
        setSaving(true);
        setFailure(undefined);
        try {
            await onChange(open ? "resolved" : "open");
        } catch (caught) {
            setFailure(errorMessage(caught));
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="flex flex-col gap-3 border border-line-strong bg-panel px-5 py-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div
                    role="status"
                    className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-fg-2"
                >
                    <StatusBadge issue={issue} />
                    <span className="min-w-0">
                        {!open && issue.resolvedAt !== null ? (
                            <>
                                Marked as fixed <TimeAgo at={issue.resolvedAt} now={now} />. It
                                reopens by itself if this error happens again.
                            </>
                        ) : issue.regressed && issue.regressedAt !== null ? (
                            <>
                                This was marked as fixed, then happened again{" "}
                                <TimeAgo at={issue.regressedAt} now={now} />.
                            </>
                        ) : (
                            "Not fixed yet. Once your fix is live, mark it as resolved."
                        )}
                    </span>
                </div>
                {role === "ADMIN" || role === "MEMBER" ? (
                    <button
                        type="button"
                        disabled={saving}
                        onClick={() => void change()}
                        className={
                            open
                                ? "bg-accent px-4 py-2.5 text-[13px] font-semibold text-accent-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-60"
                                : "border border-line-strong px-4 py-2.5 text-[13px] text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:opacity-60"
                        }
                    >
                        {saving ? "Saving..." : open ? "Mark as resolved" : "Reopen issue"}
                    </button>
                ) : role === "VIEWER" ? (
                    <span className="text-xs text-muted">Viewers can't change the status.</span>
                ) : null}
            </div>
            {failure === undefined ? null : (
                <p role="alert" className="text-[13px] text-critical">
                    Couldn't change the status: {failure}
                </p>
            )}
        </div>
    );
}

function LatestError({ issue }: { issue: IssueDetail }) {
    const { latest } = issue;

    if (latest === null) {
        return (
            <RoutePanel title="Latest error">
                <p className="text-[13px] leading-[1.7] text-fg-2">
                    The details of this error were deleted. Visor keeps each error for{" "}
                    {issue.keptDays === 1 ? "1 day" : `${issue.keptDays} days`}.
                </p>
            </RoutePanel>
        );
    }

    return (
        <RoutePanel title="Latest error" note={formatPointTime(latest.startedAt)}>
            <div className="flex min-w-0 flex-col gap-5">
                <p className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px]">
                    <span className="text-muted">Request</span>
                    <span className="text-fg-2">{latest.method}</span>
                    <span className="min-w-0 break-all text-fg">{latest.route}</span>
                </p>
                {latest.message === issue.message && latest.message.length <= 200 ? null : (
                    <p className="max-h-60 overflow-y-auto text-[13px] leading-[1.7] break-words whitespace-pre-wrap text-fg">
                        {latest.message}
                    </p>
                )}
                <Stack frames={latest.stack} />
            </div>
        </RoutePanel>
    );
}

function Stack({ frames }: { frames: StackFrame[] }) {
    if (frames.length === 0) {
        return <p className="text-[13px] text-fg-2">This error was sent without a stack trace.</p>;
    }

    const groups = groupFrames(frames);
    const onlyLibraries = groups.every((group) => !group.app);

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <h2 className="text-[13px] leading-[1.7] text-fg-2">
                Stack trace, starting where the error was thrown.
                {onlyLibraries ? null : " Highlighted lines are your code."}
            </h2>
            <ol className="flex min-w-0 flex-col border border-line">
                {groups.map((group) =>
                    group.app ? (
                        group.frames.map((frame, index) => (
                            <li
                                key={group.start + index}
                                className="border-b border-l-2 border-b-line border-l-accent bg-surface px-4 py-2.5 last:border-b-0"
                            >
                                <Frame frame={frame} />
                            </li>
                        ))
                    ) : (
                        <li key={group.start} className="border-b border-line last:border-b-0">
                            <details open={onlyLibraries}>
                                <summary className="cursor-pointer px-4 py-2.5 text-xs text-fg-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-focus">
                                    {group.frames.length}{" "}
                                    {group.frames.length === 1 ? "line" : "lines"} in libraries or
                                    Node.js
                                </summary>
                                <ol className="flex flex-col gap-2 px-4 pb-3">
                                    {group.frames.map((frame, index) => (
                                        <li key={group.start + index}>
                                            <Frame frame={frame} />
                                        </li>
                                    ))}
                                </ol>
                            </details>
                        </li>
                    ),
                )}
            </ol>
        </div>
    );
}

function Frame({ frame }: { frame: StackFrame }) {
    return (
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-0.5 text-[13px]">
            <span className={frame.app ? "break-all text-fg" : "break-all text-fg-2"}>
                {frame.function}
            </span>
            <span className="text-xs break-all text-muted">{frameLocation(frame)}</span>
        </span>
    );
}

type FrequencyProps = {
    issue: Loaded;
    range: Range;
    organizationId: string;
    projectId: string;
};

function Frequency({ issue, range, organizationId, projectId }: FrequencyProps) {
    const now = useNow(30_000);
    const note = keptNote(range, issue.keptDays);

    return (
        <>
            {note === undefined ? null : <p className="text-xs text-warning">{note}</p>}
            <dl className="grid grid-cols-2 gap-px border border-line bg-line lg:grid-cols-4">
                <Tile label={`Errors, ${RANGE_NAMES[range]}`}>{formatCount(issue.rangeCount)}</Tile>
                <Tile label="Errors, all time">{formatCount(issue.totalCount)}</Tile>
                <Tile label="First seen">
                    <TimeAgo at={issue.firstSeenAt} now={now} />
                </Tile>
                <Tile label="Last seen">
                    <TimeAgo at={issue.lastSeenAt} now={now} />
                </Tile>
            </dl>
            <OccurrencesChart points={issue.series} range={range} deploys={issue.deploys} />
            <div className="grid min-w-0 items-start gap-6 lg:grid-cols-2">
                <RoutePanel title={`Routes hit, ${RANGE_NAMES[range]}`}>
                    {issue.routes.length === 0 ? (
                        <p className="text-[13px] text-fg-2">No errors in this range.</p>
                    ) : (
                        <ul className="flex flex-col gap-3 text-[13px]">
                            {issue.routes.map((entry) => (
                                <li
                                    key={`${entry.method} ${entry.route}`}
                                    className="flex items-baseline justify-between gap-4"
                                >
                                    <Link
                                        to={routeDetailPath(
                                            organizationId,
                                            projectId,
                                            entry.method,
                                            entry.route,
                                            range,
                                        )}
                                        className="min-w-0 break-all text-fg underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                                    >
                                        <span className="text-fg-2">{entry.method}</span>{" "}
                                        {entry.route}
                                    </Link>
                                    <span className="shrink-0 text-fg-2 tabular-nums">
                                        {countErrors(entry.count)}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </RoutePanel>
                <RoutePanel title="Most recent errors" note="Up to 20, any time range">
                    <RecentErrors issue={issue} />
                </RoutePanel>
            </div>
        </>
    );
}

function RecentErrors({ issue }: { issue: IssueDetail }) {
    const route = sharedRoute(issue.recent);

    if (issue.recent.length === 0) {
        return <p className="text-[13px] text-fg-2">None are kept any more.</p>;
    }

    if (route !== undefined) {
        return (
            <div className="flex flex-col gap-4 text-[13px]">
                <p className="break-all text-fg-2">
                    {issue.recent.length === 1 ? "On" : "All on"}{" "}
                    <span className="text-fg">{route}</span>
                </p>
                <ol className="grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-x-6 gap-y-2.5 text-fg-2 tabular-nums">
                    {issue.recent.map((entry) => (
                        <li key={entry.id}>
                            <time dateTime={entry.startedAt}>
                                {formatPointTime(entry.startedAt)}
                            </time>
                        </li>
                    ))}
                </ol>
            </div>
        );
    }

    return (
        <ol className="flex flex-col gap-3 text-[13px]">
            {issue.recent.map((entry) => (
                <li
                    key={entry.id}
                    className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"
                >
                    <time dateTime={entry.startedAt} className="shrink-0 text-fg-2">
                        {formatPointTime(entry.startedAt)}
                    </time>
                    <span className="min-w-0 break-all text-fg">
                        <span className="text-fg-2">{entry.method}</span> {entry.route}
                    </span>
                </li>
            ))}
        </ol>
    );
}

function Tile({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="flex min-w-0 flex-col justify-between gap-3 bg-panel px-5 py-4">
            <dt className="label">{label}</dt>
            <dd className="font-display text-[24px] leading-tight font-semibold tracking-[-0.02em] break-words text-fg">
                {children}
            </dd>
        </div>
    );
}
