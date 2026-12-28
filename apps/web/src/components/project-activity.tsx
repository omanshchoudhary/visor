import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { Command, Label, cx } from "@visorhq/ui";

import { useNow } from "../metrics/use-now.ts";
import type { Role } from "../api/organizations.ts";
import { getProjectActivity } from "../api/projects.ts";
import type { ProjectActivity as Activity } from "../api/projects.ts";
import {
    KEY_ENV,
    activityState,
    envLine,
    isRecentEvent,
    middlewareSnippet,
    statusTone,
    timeAgo,
} from "./activity-format.ts";
import type { StatusTone } from "./activity-format.ts";
import { CodeBlock } from "./code-block.tsx";

const WAITING_POLL_MS = 3000;
const LIVE_POLL_MS = 10_000;
const ARRIVED_MS = 60_000;

const toneText: Record<StatusTone, string> = {
    good: "text-good",
    warning: "text-warning",
    critical: "text-critical",
};

function useActivity(organizationId: string, projectId: string, onArrived?: () => void) {
    const [activity, setActivity] = useState<Activity | undefined>(undefined);
    const [failed, setFailed] = useState(false);
    const [justArrived, setJustArrived] = useState(false);
    const onArrivedRef = useRef(onArrived);

    useEffect(() => {
        onArrivedRef.current = onArrived;
    }, [onArrived]);

    useEffect(() => {
        let ignore = false;
        let inFlight = false;
        let waiting = true;
        // only celebrate when the switch happens in front of the user, not on every visit
        let sawWaiting = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let arrivedTimer: ReturnType<typeof setTimeout> | undefined;

        async function poll() {
            if (inFlight) return;
            inFlight = true;
            clearTimeout(timer);

            try {
                if (document.visibilityState === "visible") {
                    try {
                        const next = await getProjectActivity(organizationId, projectId);
                        if (ignore) return;
                        const state = activityState(next);
                        waiting = state === "waiting";
                        if (state === "live" && sawWaiting) {
                            setJustArrived(true);
                            onArrivedRef.current?.();
                            arrivedTimer = setTimeout(() => setJustArrived(false), ARRIVED_MS);
                        }
                        sawWaiting = waiting;
                        setActivity(next);
                        setFailed(false);
                    } catch {
                        if (ignore) return;
                        setFailed(true);
                    }
                }
            } finally {
                inFlight = false;
                if (!ignore) {
                    timer = setTimeout(() => void poll(), waiting ? WAITING_POLL_MS : LIVE_POLL_MS);
                }
            }
        }

        function onVisible() {
            if (document.visibilityState === "visible") void poll();
        }

        void poll();
        document.addEventListener("visibilitychange", onVisible);

        return () => {
            ignore = true;
            clearTimeout(timer);
            clearTimeout(arrivedTimer);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [organizationId, projectId]);

    return { activity, failed, justArrived };
}

function Beacon({ live }: { live: boolean }) {
    const color = live ? "bg-good" : "bg-accent";

    return (
        <span className="relative flex size-2.5 shrink-0" aria-hidden="true">
            <span
                className={cx(
                    "absolute inline-flex size-full animate-ping opacity-60 motion-reduce:animate-none",
                    color,
                )}
            />
            <span className={cx("relative inline-flex size-2.5", color)} />
        </span>
    );
}

type StepProps = {
    index: number;
    title: string;
    done?: boolean;
    code?: ReactNode;
    children?: ReactNode;
};

function Step({ index, title, done = false, code, children }: StepProps) {
    return (
        <li className="grid grid-cols-[44px_minmax(0,1fr)] gap-y-3 border-b border-line px-6 py-5 last:border-b-0">
            <span className={cx("label pt-0.5", done ? "text-good" : "text-muted")}>
                {done ? "✓" : String(index).padStart(2, "0")}
            </span>
            <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-x-12">
                <div className="flex min-w-0 flex-col gap-3">
                    <span className={cx("text-sm", done ? "text-fg-2" : "text-fg")}>{title}</span>
                    {children}
                </div>
                {code === undefined ? null : (
                    <div className="flex min-w-0 flex-col gap-3">{code}</div>
                )}
            </div>
        </li>
    );
}

type SetupStepsProps = {
    role: Role | undefined;
    hasIngestKey: boolean;
    revealedKey: string | undefined;
};

function SetupSteps({ role, hasIngestKey, revealedKey }: SetupStepsProps) {
    const url = window.location.origin;
    const kw = "text-muted";
    const str = "text-accent-text";

    return (
        <ol className="flex flex-col">
            <Step index={1} title="Create an ingest key" done={hasIngestKey}>
                {role !== "ADMIN" ? (
                    <p className="text-[13px] leading-[1.7] text-fg-2">
                        {hasIngestKey
                            ? "Ask an admin of this organization for the full key."
                            : "An admin of this organization can create one and give it to you."}
                    </p>
                ) : hasIngestKey ? null : (
                    <p className="text-[13px] leading-[1.7] text-fg-2">
                        Use the form under <span className="text-fg">New key</span> below. Pick the
                        ingest type, it can only write events.
                    </p>
                )}
            </Step>
            <Step
                index={2}
                title="Install the SDK"
                code={<Command command="pnpm add @visorhq/node" />}
            />
            <Step
                index={3}
                title="Add Visor around your routes"
                code={
                    <>
                        <CodeBlock file="src/app.ts" code={middlewareSnippet(url)}>
                            <span className={kw}>import</span> {"{ visor }"}{" "}
                            <span className={kw}>from</span>{" "}
                            <span className={str}>"@visorhq/node"</span>;{"\n\n"}
                            <span className={kw}>const</span> v = visor({"{"}
                            {"\n"}
                            {"    "}url: <span className={str}>"{url}"</span>,{"\n"}
                            {"    "}key: process.env.{KEY_ENV},{"\n"}
                            {"}"});{"\n\n"}
                            app.use(v);{"\n\n"}
                            <span className={kw}>{"// your routes"}</span>
                            {"\n\n"}
                            app.use(v.errorHandler());
                        </CodeBlock>
                        <CodeBlock file=".env" code={envLine(revealedKey)}>
                            {KEY_ENV}=
                            {revealedKey === undefined ? (
                                <span className="text-muted">{"<your ingest key>"}</span>
                            ) : (
                                <span className={str}>{revealedKey}</span>
                            )}
                        </CodeBlock>
                    </>
                }
            >
                <p className="text-[13px] leading-[1.7] text-fg-2">
                    <span className="text-fg">app.use(v)</span> records requests, so it goes before
                    your routes. <span className="text-fg">v.errorHandler()</span> records errors,
                    so it goes after them. If you have your own error handler, put Visor's just
                    before it.
                </p>
            </Step>
            <Step index={4} title="Send a request to your app">
                <p className="text-[13px] leading-[1.7] text-fg-2">
                    Hit any route. The SDK sends events within 5 seconds, and this page switches to
                    live on its own.
                </p>
            </Step>
        </ol>
    );
}

type WaitingProps = SetupStepsProps & { failed: boolean };

function Waiting({ role, hasIngestKey, revealedKey, failed }: WaitingProps) {
    return (
        <section
            aria-labelledby="setup-title"
            className="flex flex-col border border-line-strong bg-panel"
        >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-strong px-6 py-4">
                <div className="flex items-center gap-3" role="status" aria-live="polite">
                    <Beacon live={false} />
                    <h2 id="setup-title" className="text-sm text-fg">
                        Waiting for first event
                    </h2>
                </div>
                <Label className={failed ? "text-critical" : undefined}>
                    {failed ? "Can't reach Visor, retrying" : "Checking every 3s"}
                </Label>
            </div>
            {role === "VIEWER" ? (
                <p className="px-6 py-5 text-[13px] leading-[1.7] text-fg-2">
                    An admin of this organization can create an ingest key and connect the app.
                </p>
            ) : (
                <SetupSteps role={role} hasIngestKey={hasIngestKey} revealedKey={revealedKey} />
            )}
        </section>
    );
}

type LiveProps = {
    lastEvent: NonNullable<Activity["lastEvent"]>;
    justArrived: boolean;
    failed: boolean;
};

function Live({ lastEvent, justArrived, failed }: LiveProps) {
    const now = useNow(1000);
    const recent = isRecentEvent(lastEvent.startedAt, now);

    return (
        <section
            aria-labelledby="live-title"
            className={cx(
                "flex flex-col border bg-panel",
                justArrived ? "border-good" : "border-line-strong",
            )}
        >
            <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 px-6 py-4">
                <div className="flex items-center gap-3" role="status" aria-live="polite">
                    {recent ? (
                        <Beacon live />
                    ) : (
                        <span className="size-2.5 shrink-0 bg-line-strong" aria-hidden="true" />
                    )}
                    <h2 id="live-title" className="text-sm text-fg">
                        {justArrived
                            ? "First event received"
                            : recent
                              ? "Live"
                              : "No recent events"}
                    </h2>
                </div>
                <p className="order-last flex w-full min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-sm sm:order-none sm:w-auto sm:flex-1">
                    <span className="text-fg-2">{lastEvent.method}</span>
                    <span className="min-w-0 break-all text-fg">{lastEvent.route}</span>
                    <span className="text-muted">→</span>
                    <span className={toneText[statusTone(lastEvent.statusCode)]}>
                        {lastEvent.statusCode}
                    </span>
                </p>
                <Label className={failed ? "text-critical" : undefined}>
                    {failed
                        ? "Can't reach Visor, retrying"
                        : `Last event ${timeAgo(lastEvent.startedAt, now)}`}
                </Label>
            </div>
            {justArrived ? (
                <p className="border-t border-line px-6 py-4 text-[13px] leading-[1.7] text-fg-2">
                    Your app, the SDK and Visor are connected. New requests are counted below within
                    a couple of minutes.
                </p>
            ) : null}
        </section>
    );
}

function Quiet({ failed }: { failed: boolean }) {
    return (
        <section
            aria-labelledby="quiet-title"
            className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 border border-line-strong bg-panel px-6 py-4"
        >
            <div className="flex items-center gap-3" role="status" aria-live="polite">
                <span className="size-2.5 shrink-0 bg-line-strong" aria-hidden="true" />
                <h2 id="quiet-title" className="text-sm text-fg">
                    No recent events
                </h2>
            </div>
            <Label className={failed ? "text-critical" : undefined}>
                {failed ? "Can't reach Visor, retrying" : "Checking every 10s"}
            </Label>
        </section>
    );
}

type ProjectActivityProps = {
    organizationId: string;
    projectId: string;
    role: Role | undefined;
    hasIngestKey: boolean | undefined;
    revealedKey: string | undefined;
    onFirstEvent?: () => void;
    children?: ReactNode;
};

export function ProjectActivity({
    organizationId,
    projectId,
    role,
    hasIngestKey,
    revealedKey,
    onFirstEvent,
    children,
}: ProjectActivityProps) {
    const { activity, failed, justArrived } = useActivity(organizationId, projectId, onFirstEvent);

    if (activity === undefined) {
        return failed ? (
            <p role="alert" className="text-[13px] text-critical">
                Couldn't load this project's activity. Retrying every few seconds.
            </p>
        ) : null;
    }

    if (activityState(activity) === "waiting") {
        return hasIngestKey === undefined ? null : (
            <Waiting
                role={role}
                hasIngestKey={hasIngestKey}
                revealedKey={revealedKey}
                failed={failed}
            />
        );
    }

    return (
        <>
            {activity.lastEvent === null ? (
                <Quiet failed={failed} />
            ) : (
                <Live lastEvent={activity.lastEvent} justArrived={justArrived} failed={failed} />
            )}
            {children}
        </>
    );
}
