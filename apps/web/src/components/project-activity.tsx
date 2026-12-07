import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { Command, Label, cx } from "@visorhq/ui";

import { getProjectActivity } from "../api/projects.ts";
import type { ProjectActivity as Activity } from "../api/projects.ts";
import { KEY_ENV, envLine, middlewareSnippet, statusTone, timeAgo } from "./activity-format.ts";
import type { StatusTone } from "./activity-format.ts";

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
        let live = false;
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
                        live = next.lastEvent !== null;
                        if (!live) sawWaiting = true;
                        if (live && sawWaiting) {
                            sawWaiting = false;
                            setJustArrived(true);
                            onArrivedRef.current?.();
                            arrivedTimer = setTimeout(() => setJustArrived(false), ARRIVED_MS);
                        }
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
                    timer = setTimeout(() => void poll(), live ? LIVE_POLL_MS : WAITING_POLL_MS);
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

function useNow(intervalMs: number): number {
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), intervalMs);

        return () => clearInterval(timer);
    }, [intervalMs]);

    return now;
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

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
    const [copied, setCopied] = useState(false);
    const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    useEffect(() => () => clearTimeout(timerRef.current), []);

    async function copy() {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            clearTimeout(timerRef.current);
            timerRef.current = setTimeout(() => setCopied(false), 1500);
        } catch {
            setCopied(false);
        }
    }

    return (
        <button
            type="button"
            onClick={() => void copy()}
            className="label px-[18px] text-fg-2 hover:text-fg"
        >
            {copied ? "Copied" : label}
        </button>
    );
}

function CodeBlock({ file, code, children }: { file: string; code: string; children: ReactNode }) {
    return (
        <div className="border border-line-strong bg-bg">
            <div className="flex items-center justify-between border-b border-line">
                <span className="px-[18px] py-2.5 text-xs text-muted">{file}</span>
                <CopyButton text={code} />
            </div>
            <pre className="overflow-x-auto px-5 py-4 text-[13px] leading-[1.8] text-fg">
                {children}
            </pre>
        </div>
    );
}

type StepProps = {
    index: number;
    title: string;
    done?: boolean;
    children: ReactNode;
};

function Step({ index, title, done = false, children }: StepProps) {
    return (
        <li className="grid grid-cols-[44px_minmax(0,1fr)] gap-y-3 border-b border-line px-6 py-5 last:border-b-0">
            <span className={cx("label pt-0.5", done ? "text-good" : "text-muted")}>
                {done ? "✓" : String(index).padStart(2, "0")}
            </span>
            <div className="flex min-w-0 flex-col gap-3">
                <span className={cx("text-sm", done ? "text-fg-2" : "text-fg")}>{title}</span>
                {children}
            </div>
        </li>
    );
}

type WaitingProps = {
    hasIngestKey: boolean;
    revealedKey: string | undefined;
    failed: boolean;
};

function Waiting({ hasIngestKey, revealedKey, failed }: WaitingProps) {
    const url = window.location.origin;
    const kw = "text-muted";
    const str = "text-accent-text";

    return (
        <section
            aria-labelledby="setup-title"
            className="flex max-w-[720px] flex-col border border-line-strong bg-panel"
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
            <ol className="flex flex-col">
                <Step index={1} title="Create an ingest key" done={hasIngestKey}>
                    {hasIngestKey ? null : (
                        <p className="text-[13px] leading-[1.7] text-fg-2">
                            Use the form under <span className="text-fg">New key</span> below. Pick
                            the ingest type, it can only write events.
                        </p>
                    )}
                </Step>
                <Step index={2} title="Install the SDK">
                    <Command command="pnpm add @visorhq/node" />
                </Step>
                <Step index={3} title="Add the middleware before your routes">
                    <CodeBlock file="src/app.ts" code={middlewareSnippet(url)}>
                        <span className={kw}>import</span> {"{ visor }"}{" "}
                        <span className={kw}>from</span>{" "}
                        <span className={str}>"@visorhq/node"</span>;{"\n\n"}
                        app.use({"\n"}
                        {"    "}visor({"{"}
                        {"\n"}
                        {"        "}url: <span className={str}>"{url}"</span>,{"\n"}
                        {"        "}key: process.env.{KEY_ENV},{"\n"}
                        {"    "}
                        {"}"}),{"\n"});
                    </CodeBlock>
                    <CodeBlock file=".env" code={envLine(revealedKey)}>
                        {KEY_ENV}=
                        {revealedKey === undefined ? (
                            <span className="text-muted">{"<your ingest key>"}</span>
                        ) : (
                            <span className={str}>{revealedKey}</span>
                        )}
                    </CodeBlock>
                </Step>
                <Step index={4} title="Send a request to your app">
                    <p className="text-[13px] leading-[1.7] text-fg-2">
                        Hit any route. The SDK sends events within 5 seconds, and this page switches
                        to live on its own.
                    </p>
                </Step>
            </ol>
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

    return (
        <section
            aria-labelledby="live-title"
            className={cx(
                "flex max-w-[720px] flex-col border bg-panel",
                justArrived ? "border-good" : "border-line-strong",
            )}
        >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-6 py-4">
                <div className="flex items-center gap-3" role="status" aria-live="polite">
                    <Beacon live />
                    <h2 id="live-title" className="text-sm text-fg">
                        {justArrived ? "First event received" : "Live"}
                    </h2>
                </div>
                <Label className={failed ? "text-critical" : undefined}>
                    {failed
                        ? "Can't reach Visor, retrying"
                        : `Last event ${timeAgo(lastEvent.startedAt, now)}`}
                </Label>
            </div>
            <div className="flex flex-col gap-3 px-6 py-5">
                <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
                    <span className="text-fg-2">{lastEvent.method}</span>
                    <span className="min-w-0 break-all text-fg">{lastEvent.route}</span>
                    <span className="text-muted">→</span>
                    <span className={toneText[statusTone(lastEvent.statusCode)]}>
                        {lastEvent.statusCode}
                    </span>
                </p>
                {justArrived ? (
                    <p className="text-[13px] leading-[1.7] text-fg-2">
                        Your app, the SDK and Visor are connected. Every request from here on is
                        recorded.
                    </p>
                ) : null}
            </div>
        </section>
    );
}

type ProjectActivityProps = {
    organizationId: string;
    projectId: string;
    hasIngestKey: boolean;
    revealedKey: string | undefined;
    onFirstEvent?: () => void;
    children?: ReactNode;
};

export function ProjectActivity({
    organizationId,
    projectId,
    hasIngestKey,
    revealedKey,
    onFirstEvent,
    children,
}: ProjectActivityProps) {
    const { activity, failed, justArrived } = useActivity(organizationId, projectId, onFirstEvent);

    if (activity === undefined) {
        return null;
    }

    if (activity.lastEvent === null) {
        return <Waiting hasIngestKey={hasIngestKey} revealedKey={revealedKey} failed={failed} />;
    }

    return (
        <>
            <Live lastEvent={activity.lastEvent} justArrived={justArrived} failed={failed} />
            {children}
        </>
    );
}
