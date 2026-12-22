import type { ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router";

import { Label, cx } from "@visorhq/ui";

import { listIssues } from "../api/issues.ts";
import type { IssueList, IssueListRow, IssueState } from "../api/issues.ts";
import type { Range } from "../api/metrics.ts";
import { StatusBadge, TimeAgo, TrendBars } from "../components/issue-ui.tsx";
import { RangeChips } from "../components/range-chips.tsx";
import { Spinner } from "../components/spinner.tsx";
import { errorMessage } from "../components/ui.ts";
import { RANGE_NAMES, formatCount } from "../metrics/format.ts";
import { countErrors, issuePath, keptNote, parseIssueState } from "../metrics/issues.ts";
import { useNow } from "../metrics/use-now.ts";
import { useRange } from "../metrics/use-range.ts";
import { useRefreshing } from "../metrics/use-refreshing.ts";

const STATES: { state: IssueState; text: string }[] = [
    { state: "open", text: "Open" },
    { state: "resolved", text: "Resolved" },
];

const HANDLER_SNIPPET = `const v = visor({ url, key });

app.use(v);

// your routes

app.use(v.errorHandler());`;

export function ProjectIssuesPage() {
    const { organizationId, projectId } = useParams<{
        organizationId: string;
        projectId: string;
    }>();

    if (organizationId === undefined || projectId === undefined) {
        return null;
    }

    return <IssuesContent organizationId={organizationId} projectId={projectId} />;
}

function IssuesContent({
    organizationId,
    projectId,
}: {
    organizationId: string;
    projectId: string;
}) {
    const [range, setRange] = useRange();
    const [params, setParams] = useSearchParams();
    const state = parseIssueState(params.get("status"));
    const { data, error, loading } = useRefreshing(
        `${organizationId}:${projectId}:${state}:${range}`,
        () => listIssues(organizationId, projectId, state, range),
    );

    function setState(next: IssueState) {
        setParams(
            (current) => {
                const updated = new URLSearchParams(current);
                if (next === "open") updated.delete("status");
                else updated.set("status", next);
                return updated;
            },
            { replace: true },
        );
    }

    return (
        <section className="flex min-w-0 flex-col gap-8">
            <div className="flex flex-wrap items-end justify-between gap-5">
                <div className="flex flex-col gap-3">
                    <Label>Issues</Label>
                    <h1 className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em] text-fg">
                        Errors, grouped by bug
                    </h1>
                    <p className="max-w-[620px] text-[13px] leading-[1.7] text-fg-2">
                        One issue is one bug. If the same bug throws 500 errors, it is still one
                        issue with a count of 500.
                    </p>
                </div>
                <RangeChips range={range} onChange={setRange} />
            </div>
            <div role="group" aria-label="Issue status" className="flex flex-wrap">
                {STATES.map(({ state: option, text }) => (
                    <button
                        key={option}
                        type="button"
                        aria-pressed={option === state}
                        onClick={() => setState(option)}
                        className={cx(
                            "-ml-px border px-4 py-2 text-xs first:ml-0 focus-visible:relative focus-visible:outline-2 focus-visible:outline-focus",
                            option === state
                                ? "z-[1] border-accent-text bg-accent text-accent-fg"
                                : "border-line-strong text-fg-2 hover:text-fg",
                        )}
                    >
                        {text}
                        {data === undefined
                            ? null
                            : ` (${formatCount(option === "open" ? data.openCount : data.resolvedCount)})`}
                    </button>
                ))}
            </div>
            {error !== undefined && data === undefined ? (
                <p role="alert" className="text-[13px] text-critical">
                    {errorMessage(error)}
                </p>
            ) : loading || data === undefined ? (
                <Spinner label="Loading issues..." />
            ) : (
                <>
                    {error === undefined ? null : (
                        <p role="alert" className="text-[13px] text-critical">
                            Couldn't refresh. Showing the last issues we had.
                        </p>
                    )}
                    {data.issues.length === 0 ? (
                        <Empty data={data} state={state} />
                    ) : (
                        <IssuesTable
                            data={data}
                            state={state}
                            range={range}
                            hrefFor={(issue) =>
                                issuePath(organizationId, projectId, issue.id, range)
                            }
                        />
                    )}
                </>
            )}
        </section>
    );
}

function Empty({ data, state }: { data: IssueList; state: IssueState }) {
    if (state === "resolved") {
        return (
            <Notice title="No resolved issues">
                Open an issue and choose "Mark as resolved" once the bug is fixed. It moves here.
            </Notice>
        );
    }

    if (data.resolvedCount > 0) {
        return (
            <Notice title="No open issues">
                Every known bug is marked as resolved. If one happens again, it comes back here.
            </Notice>
        );
    }

    return (
        <div className="flex max-w-[720px] flex-col gap-4">
            <Notice title="No errors recorded yet">
                Either nothing has failed, or Visor's error handler isn't installed. It goes after
                your routes and before your own error handler, if you have one:
            </Notice>
            <pre
                tabIndex={0}
                aria-label="Error handler setup"
                className="overflow-x-auto border border-line-strong bg-bg px-5 py-4 text-[13px] leading-[1.8] text-fg focus-visible:outline-2 focus-visible:outline-focus"
            >
                {HANDLER_SNIPPET}
            </pre>
        </div>
    );
}

function Notice({ title, children }: { title: string; children: string }) {
    return (
        <div className="flex max-w-[720px] flex-col gap-2 border border-line bg-panel px-6 py-5">
            <span className="text-sm text-fg">{title}</span>
            <p className="text-[13px] leading-[1.7] text-fg-2">{children}</p>
        </div>
    );
}

type TableProps = {
    data: IssueList;
    state: IssueState;
    range: Range;
    hrefFor: (issue: IssueListRow) => string;
};

function IssuesTable({ data, state, range, hrefFor }: TableProps) {
    const now = useNow(30_000);
    const total = state === "open" ? data.openCount : data.resolvedCount;
    const note = keptNote(range, data.keptDays);
    const rangeName = RANGE_NAMES[range];

    return (
        <div className="flex flex-col gap-3">
            <p className="text-xs text-muted" aria-live="polite">
                {total > data.issues.length
                    ? `Showing ${formatCount(data.issues.length)} of ${formatCount(total)} ${state} issues`
                    : `${formatCount(total)} ${state} ${total === 1 ? "issue" : "issues"}`}
                , most errors in the {rangeName.toLowerCase()} first
            </p>
            {note === undefined ? null : <p className="text-xs text-warning">{note}</p>}
            <ul className="flex flex-col border border-line bg-panel md:hidden">
                {data.issues.map((issue) => (
                    <li key={issue.id} className="border-b border-line last:border-b-0">
                        <Link
                            to={hrefFor(issue)}
                            className="flex flex-col gap-3 px-4 py-3.5 hover:bg-surface focus-visible:outline-2 focus-visible:outline-focus"
                        >
                            <IssueName issue={issue} />
                            <TrendBars trend={issue.trend} />
                            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                                <Fact name={rangeName} value={countErrors(issue.rangeCount)} />
                                <Fact name="All time" value={countErrors(issue.totalCount)} />
                                <div className="flex flex-col gap-0.5">
                                    <dt className="text-muted">First seen</dt>
                                    <dd className="text-fg-2">
                                        <TimeAgo at={issue.firstSeenAt} now={now} />
                                    </dd>
                                </div>
                                <div className="flex flex-col gap-0.5">
                                    <dt className="text-muted">Last seen</dt>
                                    <dd className="text-fg-2">
                                        <TimeAgo at={issue.lastSeenAt} now={now} />
                                    </dd>
                                </div>
                            </dl>
                        </Link>
                    </li>
                ))}
            </ul>
            <div className="hidden overflow-x-auto border border-line bg-panel md:block">
                <table className="w-full min-w-[760px] border-collapse text-[13px]">
                    <thead>
                        <tr className="border-b border-line-strong">
                            <th
                                scope="col"
                                className="label w-full px-4 py-3 text-left font-normal"
                            >
                                Issue
                            </th>
                            <th
                                scope="col"
                                className="label px-4 py-3 text-left font-normal whitespace-nowrap"
                            >
                                Trend
                            </th>
                            <NumberHead>{rangeName}</NumberHead>
                            <NumberHead>All time</NumberHead>
                            <NumberHead>First seen</NumberHead>
                            <NumberHead>Last seen</NumberHead>
                        </tr>
                    </thead>
                    <tbody>
                        {data.issues.map((issue) => (
                            <tr
                                key={issue.id}
                                className="border-b border-line last:border-b-0 hover:bg-surface"
                            >
                                <td className="px-4 py-3 align-top">
                                    <Link
                                        to={hrefFor(issue)}
                                        className="group block focus-visible:outline-2 focus-visible:outline-focus"
                                    >
                                        <IssueName issue={issue} />
                                    </Link>
                                </td>
                                <td className="px-4 py-3 align-top">
                                    <TrendBars trend={issue.trend} />
                                </td>
                                <td className="px-4 py-3 text-right align-top whitespace-nowrap text-fg tabular-nums">
                                    {countErrors(issue.rangeCount)}
                                </td>
                                <td className="px-4 py-3 text-right align-top whitespace-nowrap text-fg-2 tabular-nums">
                                    {countErrors(issue.totalCount)}
                                </td>
                                <td className="px-4 py-3 text-right align-top text-fg-2">
                                    <TimeAgo at={issue.firstSeenAt} now={now} />
                                </td>
                                <td className="px-4 py-3 text-right align-top text-fg-2">
                                    <TimeAgo at={issue.lastSeenAt} now={now} />
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <p className="text-xs text-muted">
                Trend covers the {rangeName.toLowerCase()}, oldest on the left. Each row has its own
                scale, so compare shapes, not heights.
            </p>
        </div>
    );
}

function NumberHead({ children }: { children: ReactNode }) {
    return (
        <th scope="col" className="label px-4 py-3 text-right font-normal whitespace-nowrap">
            {children}
        </th>
    );
}

function IssueName({ issue }: { issue: IssueListRow }) {
    return (
        <span className="flex min-w-0 flex-col gap-1.5 text-[13px]">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <span className="break-all text-critical">{issue.type}</span>
                {issue.regressed ? <StatusBadge issue={issue} /> : null}
            </span>
            <span className="line-clamp-2 break-words text-fg underline-offset-4 group-hover:underline">
                {issue.message === "" ? "(no message)" : issue.message}
            </span>
            <span className="text-xs break-all text-muted">{issue.culprit}</span>
        </span>
    );
}

function Fact({ name, value }: { name: string; value: string }) {
    return (
        <div className="flex flex-col gap-0.5">
            <dt className="text-muted">{name}</dt>
            <dd className="text-fg-2 tabular-nums">{value}</dd>
        </div>
    );
}
