import { Link, useParams, useSearchParams } from "react-router";

import { Label, TriangleDown, TriangleUp, cx } from "@visorhq/ui";

import { listRouteStats } from "../api/metrics.ts";
import type { Range, RouteStat } from "../api/metrics.ts";
import { RangeChips } from "../components/range-chips.tsx";
import { Spinner } from "../components/spinner.tsx";
import { FIELD_CLASS, errorMessage } from "../components/ui.ts";
import { formatCount, formatMs, formatPercent } from "../metrics/format.ts";
import {
    defaultDir,
    errorRateTone,
    filterRoutes,
    nextSort,
    parseTableState,
    routeDetailPath,
    sortRoutes,
    writeTableState,
} from "../metrics/route-table.ts";
import type { SortDir, SortKey, TableState } from "../metrics/route-table.ts";
import { useRange } from "../metrics/use-range.ts";
import { useRefreshing } from "../metrics/use-refreshing.ts";

type Column = { key: SortKey; title: string; numeric: boolean };

const COLUMNS: Column[] = [
    { key: "method", title: "Method", numeric: false },
    { key: "route", title: "Route", numeric: false },
    { key: "requests", title: "Requests", numeric: true },
    { key: "errorRate", title: "Error rate", numeric: true },
    { key: "p50", title: "p50", numeric: true },
    { key: "p95", title: "p95", numeric: true },
    { key: "p99", title: "p99", numeric: true },
];

const TONE_TEXT = { warning: "text-warning", critical: "text-critical" } as const;

export function ProjectRoutesPage() {
    const { organizationId, projectId } = useParams<{
        organizationId: string;
        projectId: string;
    }>();

    if (organizationId === undefined || projectId === undefined) {
        return null;
    }

    return <RoutesContent organizationId={organizationId} projectId={projectId} />;
}

function RoutesContent({
    organizationId,
    projectId,
}: {
    organizationId: string;
    projectId: string;
}) {
    const [range, setRange] = useRange();
    const [params, setParams] = useSearchParams();
    const state = parseTableState(params);
    const { data, error, loading } = useRefreshing(`${organizationId}:${projectId}:${range}`, () =>
        listRouteStats(organizationId, projectId, range),
    );

    function update(next: TableState) {
        // a slower update would lose letters while typing
        setParams((current) => writeTableState(current, next), { replace: true, flushSync: true });
    }

    return (
        <section className="flex min-w-0 flex-col gap-8">
            <div className="flex flex-wrap items-end justify-between gap-5">
                <div className="flex flex-col gap-3">
                    <Label>Routes</Label>
                    <h1 className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em] text-fg">
                        Every route, side by side
                    </h1>
                </div>
                <RangeChips range={range} onChange={setRange} />
            </div>
            <div className="flex flex-col gap-2">
                <label htmlFor="route-search" className="label">
                    Search
                </label>
                <input
                    id="route-search"
                    type="search"
                    placeholder="GET /orders"
                    autoComplete="off"
                    spellCheck={false}
                    value={state.q}
                    onChange={(event) => update({ ...state, q: event.target.value })}
                    className={cx(FIELD_CLASS, "w-full max-w-[420px]")}
                />
            </div>
            {error !== undefined && data === undefined ? (
                <p role="alert" className="text-[13px] text-critical">
                    {errorMessage(error)}
                </p>
            ) : loading || data === undefined ? (
                <Spinner label="Loading routes..." />
            ) : (
                <>
                    {error === undefined ? null : (
                        <p role="alert" className="text-[13px] text-critical">
                            Couldn't refresh. Showing the last numbers we had.
                        </p>
                    )}
                    <RoutesTable
                        routes={data}
                        state={state}
                        range={range}
                        organizationId={organizationId}
                        projectId={projectId}
                        onChange={update}
                    />
                </>
            )}
        </section>
    );
}

type TableProps = {
    routes: RouteStat[];
    state: TableState;
    range: Range;
    organizationId: string;
    projectId: string;
    onChange: (next: TableState) => void;
};

function RoutesTable({ routes, state, range, organizationId, projectId, onChange }: TableProps) {
    if (routes.length === 0) {
        return (
            <div className="flex flex-col gap-2 border border-line bg-panel px-6 py-5">
                <span className="text-sm text-fg">No traffic in this range</span>
                <p className="text-[13px] leading-[1.7] text-fg-2">
                    Routes show up here once the SDK has sent events for them. Try a longer range.
                </p>
            </div>
        );
    }

    const rows = sortRoutes(filterRoutes(routes, state.q), state.sort, state.dir);

    if (rows.length === 0) {
        return (
            <div className="flex flex-col items-start gap-3 border border-line bg-panel px-6 py-5">
                <span className="text-sm text-fg">No routes match "{state.q.trim()}"</span>
                <button
                    type="button"
                    onClick={() => onChange({ ...state, q: "" })}
                    className="-my-2 py-2 text-xs text-fg-2 hover:text-fg"
                >
                    Clear search
                </button>
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-3">
            <p className="text-xs text-muted" aria-live="polite">
                {rows.length === routes.length
                    ? `${formatCount(routes.length)} ${routes.length === 1 ? "route" : "routes"}`
                    : `${formatCount(rows.length)} of ${formatCount(routes.length)} routes`}
            </p>
            <PhoneList
                rows={rows}
                state={state}
                hrefFor={(route) =>
                    routeDetailPath(organizationId, projectId, route.method, route.route, range)
                }
                onChange={onChange}
            />
            <div className="hidden overflow-x-auto border border-line bg-panel md:block">
                <table className="w-full min-w-[760px] border-collapse text-[13px]">
                    <thead>
                        <tr className="border-b border-line-strong">
                            {COLUMNS.map((column) => {
                                const active = state.sort === column.key;

                                return (
                                    <th
                                        key={column.key}
                                        scope="col"
                                        aria-sort={
                                            active
                                                ? state.dir === "asc"
                                                    ? "ascending"
                                                    : "descending"
                                                : undefined
                                        }
                                        className={cx(
                                            "p-0 font-normal",
                                            column.numeric ? "text-right" : "text-left",
                                            column.key === "route" && "w-full",
                                        )}
                                    >
                                        <button
                                            type="button"
                                            onClick={() => onChange(nextSort(state, column.key))}
                                            className={cx(
                                                "label inline-flex w-full items-center gap-1.5 px-4 py-3 whitespace-nowrap hover:text-fg",
                                                column.numeric && "flex-row-reverse",
                                                active && "text-fg",
                                            )}
                                        >
                                            {column.title}
                                            <span
                                                aria-hidden="true"
                                                className={cx(
                                                    "inline-flex w-2.5",
                                                    active ? "text-accent-text" : "invisible",
                                                )}
                                            >
                                                {active && state.dir === "asc" ? (
                                                    <TriangleUp />
                                                ) : (
                                                    <TriangleDown />
                                                )}
                                            </span>
                                        </button>
                                    </th>
                                );
                            })}
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((route) => {
                            const href = routeDetailPath(
                                organizationId,
                                projectId,
                                route.method,
                                route.route,
                                range,
                            );
                            const tone = errorRateTone(route.errorRate);

                            return (
                                <tr
                                    key={`${route.method} ${route.route}`}
                                    className="border-b border-line last:border-b-0 hover:bg-surface"
                                >
                                    <td className="px-4 py-3 align-top whitespace-nowrap text-fg-2">
                                        {route.method}
                                    </td>
                                    <td className="px-4 py-3 align-top">
                                        <Link
                                            to={href}
                                            className="break-all text-fg underline-offset-4 hover:text-accent-text hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                                        >
                                            {route.route}
                                        </Link>
                                    </td>
                                    <td className="px-4 py-3 text-right align-top text-fg tabular-nums">
                                        {formatCount(route.requests)}
                                    </td>
                                    <td
                                        className={cx(
                                            "px-4 py-3 text-right align-top tabular-nums",
                                            tone === undefined ? "text-fg-2" : TONE_TEXT[tone],
                                        )}
                                    >
                                        {formatPercent(route.errorRate)}
                                    </td>
                                    <td className="px-4 py-3 text-right align-top whitespace-nowrap text-fg-2 tabular-nums">
                                        {formatMs(route.p50)}
                                    </td>
                                    <td className="px-4 py-3 text-right align-top whitespace-nowrap text-fg-2 tabular-nums">
                                        {formatMs(route.p95)}
                                    </td>
                                    <td className="px-4 py-3 text-right align-top whitespace-nowrap text-fg-2 tabular-nums">
                                        {formatMs(route.p99)}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
            <p className="text-xs text-muted">
                Error rate counts 5xx answers. It turns amber from 1% and red from 5%.
            </p>
        </div>
    );
}

type PhoneListProps = {
    rows: RouteStat[];
    state: TableState;
    hrefFor: (route: RouteStat) => string;
    onChange: (next: TableState) => void;
};

const DIR_TEXT: Record<SortDir, string> = { asc: "Ascending", desc: "Descending" };

function PhoneList({ rows, state, hrefFor, onChange }: PhoneListProps) {
    return (
        <div className="flex flex-col gap-3 md:hidden">
            <div className="flex items-end gap-2">
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                    <label htmlFor="route-sort" className="label">
                        Sort by
                    </label>
                    <select
                        id="route-sort"
                        value={state.sort}
                        onChange={(event) => {
                            const sort = event.target.value as SortKey;
                            onChange({ ...state, sort, dir: defaultDir(sort) });
                        }}
                        className={FIELD_CLASS}
                    >
                        {COLUMNS.map((column) => (
                            <option key={column.key} value={column.key}>
                                {column.title}
                            </option>
                        ))}
                    </select>
                </div>
                <button
                    type="button"
                    aria-label={`${DIR_TEXT[state.dir]}, change sort direction`}
                    onClick={() => onChange(nextSort(state, state.sort))}
                    className="border border-line-strong px-3.5 py-2.5 text-sm text-fg-2 hover:text-fg"
                >
                    {DIR_TEXT[state.dir]}
                </button>
            </div>
            <ul className="flex flex-col border border-line bg-panel">
                {rows.map((route) => {
                    const tone = errorRateTone(route.errorRate);

                    return (
                        <li
                            key={`${route.method} ${route.route}`}
                            className="border-b border-line last:border-b-0"
                        >
                            <Link
                                to={hrefFor(route)}
                                className="flex flex-col gap-3 px-4 py-3.5 hover:bg-surface focus-visible:outline-2 focus-visible:outline-focus"
                            >
                                <span className="flex items-baseline gap-3 text-[13px]">
                                    <span className="shrink-0 text-fg-2">{route.method}</span>
                                    <span className="min-w-0 break-all text-fg">{route.route}</span>
                                </span>
                                <dl className="grid grid-cols-3 gap-x-4 gap-y-2 text-xs">
                                    <Stat name="Requests" value={formatCount(route.requests)} />
                                    <Stat
                                        name="Error rate"
                                        value={formatPercent(route.errorRate)}
                                        className={tone === undefined ? undefined : TONE_TEXT[tone]}
                                    />
                                    <Stat name="p50" value={formatMs(route.p50)} />
                                    <Stat name="p95" value={formatMs(route.p95)} />
                                    <Stat name="p99" value={formatMs(route.p99)} />
                                </dl>
                            </Link>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

function Stat({ name, value, className }: { name: string; value: string; className?: string }) {
    return (
        <div className="flex flex-col gap-0.5">
            <dt className="text-muted">{name}</dt>
            <dd className={cx("tabular-nums", className ?? "text-fg-2")}>{value}</dd>
        </div>
    );
}
