import type { ReactNode } from "react";
import { useParams } from "react-router";

import { Label, cx } from "@visorhq/ui";

import { listDeploys } from "../api/deploys.ts";
import type { DeployReport } from "../api/deploys.ts";
import type { Summary } from "../api/metrics.ts";
import { CodeBlock } from "../components/code-block.tsx";
import { TimeAgo } from "../components/issue-ui.tsx";
import { Spinner } from "../components/spinner.tsx";
import { errorMessage } from "../components/ui.ts";
import { VersionLink } from "../components/version-link.tsx";
import { actionsSnippet, outcomeOf, versionSnippet } from "../metrics/deploys.ts";
import type { Outcome } from "../metrics/deploys.ts";
import { formatCount, formatMs, formatPercent } from "../metrics/format.ts";
import { useNow } from "../metrics/use-now.ts";
import { useRefreshing } from "../metrics/use-refreshing.ts";

const SECRETS_GUIDE =
    "https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets";
const HEROKU_GUIDE = "https://devcenter.heroku.com/articles/dyno-metadata";

const TONES: Record<Outcome["tone"], string> = {
    bad: "border-critical text-critical",
    good: "border-good text-good",
    neutral: "border-line-strong text-fg-2",
};

const METRICS: { name: string; show: (side: Summary) => string }[] = [
    { name: "5xx error rate", show: (side) => formatPercent(side.errorRate) },
    { name: "p95 latency", show: (side) => formatMs(side.p95) },
    { name: "Requests", show: (side) => formatCount(side.requests) },
];

export function ProjectDeploysPage() {
    const { organizationId, projectId } = useParams<{
        organizationId: string;
        projectId: string;
    }>();

    if (organizationId === undefined || projectId === undefined) {
        return null;
    }

    return <DeploysContent organizationId={organizationId} projectId={projectId} />;
}

function DeploysContent({
    organizationId,
    projectId,
}: {
    organizationId: string;
    projectId: string;
}) {
    const { data, error, loading } = useRefreshing(`${organizationId}:${projectId}`, () =>
        listDeploys(organizationId, projectId),
    );

    return (
        <section className="flex min-w-0 flex-col gap-8">
            <div className="flex flex-col gap-3">
                <Label>Deploys</Label>
                <h1 className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em] text-fg">
                    Did that deploy break anything?
                </h1>
                <p className="max-w-[620px] text-[13px] leading-[1.7] text-fg-2">
                    Visor compares the 30 minutes before each deploy with the 30 minutes after it.
                </p>
            </div>
            {error === undefined ? null : (
                <p role="alert" className="text-[13px] text-critical">
                    {data === undefined
                        ? errorMessage(error)
                        : "Couldn't refresh. Showing the last deploys we had."}
                </p>
            )}
            {loading ? (
                <Spinner label="Loading deploys..." />
            ) : data === undefined ? null : data.length === 0 ? (
                <Setup title="No deploys recorded yet" />
            ) : (
                <>
                    <DeployList deploys={data} />
                    <details className="group flex flex-col">
                        <summary className="w-fit cursor-pointer text-[13px] text-fg-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-focus">
                            How deploys are recorded
                        </summary>
                        <div className="pt-5">
                            <Setup title="Two ways to record a deploy" />
                        </div>
                    </details>
                </>
            )}
        </section>
    );
}

function DeployList({ deploys }: { deploys: DeployReport[] }) {
    const now = useNow(30_000);

    return (
        <div className="flex flex-col gap-3">
            <ul className="flex flex-col border border-line bg-panel">
                {deploys.map((deploy) => (
                    <li
                        key={deploy.id}
                        className="grid gap-x-8 gap-y-4 border-b border-line px-5 py-4 last:border-b-0 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:items-center"
                    >
                        <div className="flex min-w-0 flex-col gap-2 text-sm">
                            <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
                                <VersionLink deploy={deploy} />
                                <OutcomeBadge outcome={outcomeOf(deploy)} />
                            </span>
                            <span className="text-xs text-muted">
                                Deployed <TimeAgo at={deploy.deployedAt} now={now} />
                            </span>
                        </div>
                        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-3">
                            {METRICS.map(({ name, show }) => (
                                <div key={name} className="flex flex-col gap-1">
                                    <dt className="text-xs text-muted">{name}</dt>
                                    <dd className="text-[13px] text-fg-2 tabular-nums">
                                        <Change deploy={deploy} show={show} />
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    </li>
                ))}
            </ul>
            <p className="max-w-[720px] text-xs leading-[1.7] text-muted">
                If another deploy happened within those 30 minutes, only the time in between counts.
                Each side needs at least 20 requests. A deploy marked as worse is a strong hint, not
                proof: more traffic or a slow database can look the same. The numbers behind this
                are deleted after 7 days by default, so older deploys show no data.
            </p>
        </div>
    );
}

function Change({ deploy, show }: { deploy: DeployReport; show: (side: Summary) => string }) {
    if (deploy.before === null && deploy.after === null) {
        return <Side side={null} show={show} />;
    }

    return (
        <>
            <Side side={deploy.before} show={show} />
            <span className="px-2 text-muted">to</span>
            <span className="text-fg">
                <Side side={deploy.after} show={show} />
            </span>
        </>
    );
}

function Side({ side, show }: { side: Summary | null; show: (side: Summary) => string }) {
    return side === null ? (
        <span className="text-muted" title="No requests recorded">
            no data
        </span>
    ) : (
        show(side)
    );
}

function OutcomeBadge({ outcome }: { outcome: Outcome }) {
    return (
        <span
            className={cx(
                "inline-flex w-fit shrink-0 border px-2 py-0.5 text-xs",
                TONES[outcome.tone],
            )}
        >
            {outcome.text}
        </span>
    );
}

function Guide({ href, children }: { href: string; children: string }) {
    return (
        <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="text-accent-text underline underline-offset-4"
        >
            {children}
        </a>
    );
}

function Way({ title, code, children }: { title: string; code: ReactNode; children: ReactNode }) {
    return (
        <div className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-col gap-2">
                <h3 className="text-sm text-fg">{title}</h3>
                <p className="text-[13px] leading-[1.7] text-fg-2">{children}</p>
            </div>
            {code}
        </div>
    );
}

function Setup({ title }: { title: string }) {
    const url = window.location.origin;
    const actions = actionsSnippet(url);
    const version = versionSnippet(url);

    return (
        <div className="flex min-w-0 flex-col gap-6">
            <div className="flex flex-col gap-2">
                <h2 className="text-sm text-fg">{title}</h2>
                <p className="max-w-[720px] text-[13px] leading-[1.7] text-fg-2">
                    Something has to tell Visor when a new version goes live. Pick the one that fits
                    how you deploy. Both use the project's ingest key, and sending the same version
                    twice in a row counts once.
                </p>
            </div>
            <div className="grid min-w-0 gap-8 lg:grid-cols-2">
                <Way
                    title="GitHub Actions deploys your app"
                    code={
                        <CodeBlock file=".github/workflows/deploy.yml" code={actions}>
                            {actions}
                        </CodeBlock>
                    }
                >
                    Add this step after the one that deploys. Save the ingest key as a{" "}
                    <Guide href={SECRETS_GUIDE}>repository secret</Guide> first.
                </Way>
                <Way
                    title="Your host deploys by itself, like Render"
                    code={
                        <CodeBlock file="src/app.ts" code={version}>
                            {version}
                        </CodeBlock>
                    }
                >
                    With <span className="text-fg">@visorhq/node</span> 0.1.1 or newer, you need
                    nothing here on Render, on Railway when it deploys from GitHub, or on Heroku
                    with <Guide href={HEROKU_GUIDE}>build metadata</Guide> turned on. Anywhere else,
                    pass <span className="text-fg">version</span> yourself, such as the commit.
                </Way>
            </div>
        </div>
    );
}
