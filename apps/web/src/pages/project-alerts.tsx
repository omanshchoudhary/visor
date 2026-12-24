import { useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Link, useParams } from "react-router";

import { Label, cx } from "@visorhq/ui";

import {
    connectSlack,
    disconnectSlack,
    getAlertSettings,
    listAlerts,
    sendTestAlert,
    setEmailAlerts,
    updateRule,
} from "../api/alerts.ts";
import type {
    AlertChannel,
    AlertHistoryItem,
    AlertRule,
    AlertSettings,
    RuleChange,
} from "../api/alerts.ts";
import { getOrganization } from "../api/organizations.ts";
import type { Role } from "../api/organizations.ts";
import { TimeAgo } from "../components/issue-ui.tsx";
import { Spinner } from "../components/spinner.tsx";
import { Split } from "../components/split.tsx";
import { FIELD_CLASS, errorMessage } from "../components/ui.ts";
import { RULE_TITLES, THRESHOLDS, historyDetail, historyTitle, lasted } from "../metrics/alerts.ts";
import { DEFAULT_RANGE } from "../metrics/format.ts";
import { issuePath } from "../metrics/issues.ts";
import { useNow } from "../metrics/use-now.ts";
import { useRefreshing } from "../metrics/use-refreshing.ts";

const SLACK_GUIDE =
    "https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/#getting_started";
const NUMBER_CLASS =
    "border border-line bg-surface px-2 py-1 text-right text-[13px] text-fg tabular-nums outline-none focus:border-line-strong disabled:opacity-60";
const LINK_BUTTON = "text-xs text-fg-2 hover:text-fg disabled:opacity-60";

type Project = { organizationId: string; projectId: string };

export function ProjectAlertsPage() {
    const { organizationId, projectId } = useParams<Project>();

    if (organizationId === undefined || projectId === undefined) {
        return null;
    }

    return (
        <AlertsContent
            key={`${organizationId}:${projectId}`}
            project={{ organizationId, projectId }}
        />
    );
}

function AlertsContent({ project }: { project: Project }) {
    const { organizationId, projectId } = project;
    const [version, setVersion] = useState(0);
    const [saved, setSaved] = useState<Loaded | undefined>(undefined);
    const { data, error } = useRefreshing(`${organizationId}:${projectId}:${version}`, async () => {
        const [settings, history, organization] = await Promise.all([
            getAlertSettings(organizationId, projectId),
            listAlerts(organizationId, projectId),
            getOrganization(organizationId),
        ]);
        const loaded = { settings, history, role: organization.role };
        setSaved(loaded);

        return loaded;
    });
    const shown = data ?? saved;

    return (
        <section className="flex min-w-0 flex-col gap-10">
            <div className="flex flex-col gap-3">
                <Label>Alerts</Label>
                <h1 className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em] text-fg">
                    Hear about it first
                </h1>
                <p className="max-w-[620px] text-[13px] leading-[1.7] text-fg-2">
                    Visor checks every minute. You get one message when a problem starts and one
                    when it's over, nothing in between.
                </p>
            </div>
            {error === undefined ? null : (
                <p role="alert" className="text-[13px] text-critical">
                    {shown === undefined
                        ? errorMessage(error)
                        : "Couldn't refresh. Showing the last alerts we had."}
                </p>
            )}
            {shown === undefined ? (
                error === undefined ? (
                    <Spinner label="Loading alerts..." />
                ) : null
            ) : (
                <Split
                    aside={
                        <Destinations
                            project={project}
                            settings={shown.settings}
                            role={shown.role}
                            onChanged={() => setVersion((current) => current + 1)}
                        />
                    }
                >
                    <Rules
                        project={project}
                        settings={shown.settings}
                        canEdit={shown.role !== "VIEWER"}
                        onChanged={() => setVersion((current) => current + 1)}
                    />
                    <History project={project} history={shown.history} />
                </Split>
            )}
        </section>
    );
}

type Loaded = { settings: AlertSettings; history: AlertHistoryItem[]; role: Role };

function useAction(onDone: () => void) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | undefined>(undefined);

    async function run(action: () => Promise<void>): Promise<boolean> {
        setBusy(true);
        setError(undefined);

        try {
            await action();
            return true;
        } catch (caught) {
            setError(errorMessage(caught));
            return false;
        } finally {
            setBusy(false);
            onDone();
        }
    }

    return { busy, error, run };
}

function Problem({ children }: { children: string | undefined }) {
    return children === undefined ? null : (
        <p role="alert" className="text-[13px] leading-[1.6] text-critical">
            {children}
        </p>
    );
}

type RulesProps = {
    project: Project;
    settings: AlertSettings;
    canEdit: boolean;
    onChanged: () => void;
};

function Rules({ project, settings, canEdit, onChanged }: RulesProps) {
    return (
        <div className="flex flex-col gap-4">
            <Label>When to alert</Label>
            <ul className="flex flex-col border border-line bg-panel">
                {settings.rules.map((rule) => (
                    <RuleRow
                        key={`${rule.kind}:${rule.threshold}:${rule.windowMinutes}`}
                        project={project}
                        rule={rule}
                        canEdit={canEdit}
                        onChanged={onChanged}
                    />
                ))}
            </ul>
            <p className="max-w-[620px] text-xs leading-[1.7] text-muted">
                The first two need at least {settings.minRequests} requests in that time, and stay
                quiet for 30 minutes after a problem ends. Bugs found within 10 minutes of a bug
                alert are sent together in the next one.
            </p>
        </div>
    );
}

function RuleRow({
    project,
    rule,
    canEdit,
    onChanged,
}: {
    project: Project;
    rule: AlertRule;
    canEdit: boolean;
    onChanged: () => void;
}) {
    const field = THRESHOLDS[rule.kind];
    const savedLimit = String(field?.toInput(rule.threshold ?? 0) ?? "");
    const savedWindow = String(rule.windowMinutes ?? "");
    const [limit, setLimit] = useState(savedLimit);
    const [window, setWindow] = useState(savedWindow);
    const now = useNow(30_000);
    const { busy, error, run } = useAction(onChanged);
    const title = RULE_TITLES[rule.kind];
    const changed = limit !== savedLimit || window !== savedWindow;

    const change = (next: RuleChange) =>
        run(() => updateRule(project.organizationId, project.projectId, rule.kind, next));

    function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (field === undefined) return;
        void change({ threshold: field.fromInput(Number(limit)), windowMinutes: Number(window) });
    }

    return (
        <li className="flex flex-col gap-2.5 border-b border-line px-5 py-4 last:border-b-0">
            <div className="flex items-start justify-between gap-4">
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-fg">
                    {title}
                    {rule.firingSince === null ? null : (
                        <span className="border border-critical px-2 py-0.5 text-xs text-critical">
                            Happening now, started <TimeAgo at={rule.firingSince} now={now} />
                        </span>
                    )}
                </span>
                <button
                    type="button"
                    role="switch"
                    aria-checked={rule.enabled}
                    aria-label={title}
                    disabled={!canEdit || busy}
                    onClick={() => void change({ enabled: !rule.enabled })}
                    className={cx(
                        "min-w-12 shrink-0 border px-3 py-1 text-xs focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-60",
                        rule.enabled
                            ? "border-accent-text bg-accent text-accent-fg"
                            : "border-line-strong text-fg-2 hover:text-fg",
                    )}
                >
                    {rule.enabled ? "On" : "Off"}
                </button>
            </div>
            {field === undefined ? (
                <p className="text-[13px] leading-[1.7] text-fg-2">
                    {rule.kind === "NEW_ISSUE"
                        ? "An error Visor hasn't seen in this project before."
                        : "A bug you marked as resolved happened again."}
                </p>
            ) : (
                <form
                    onSubmit={onSubmit}
                    className="flex flex-wrap items-center gap-x-2 gap-y-2.5 text-[13px] text-fg-2"
                >
                    {rule.kind === "ERROR_RATE" ? "More than" : "The slowest 5% take over"}
                    <input
                        type="number"
                        required
                        aria-label={`${title}, limit in ${field.unit}`}
                        min={field.min}
                        max={field.max}
                        step={field.step}
                        value={limit}
                        disabled={!canEdit}
                        onChange={(event) => setLimit(event.target.value)}
                        className={cx(NUMBER_CLASS, "w-20")}
                    />
                    {rule.kind === "ERROR_RATE"
                        ? "% of requests fail in the last"
                        : "ms in the last"}
                    <input
                        type="number"
                        required
                        aria-label={`${title}, minutes`}
                        min={1}
                        max={60}
                        step={1}
                        value={window}
                        disabled={!canEdit}
                        onChange={(event) => setWindow(event.target.value)}
                        className={cx(NUMBER_CLASS, "w-14")}
                    />
                    {window === "1" ? "minute" : "minutes"}
                    {changed ? (
                        <button
                            type="submit"
                            disabled={busy}
                            className="ml-1 bg-accent px-3 py-1 text-xs font-semibold text-accent-fg disabled:opacity-60"
                        >
                            {busy ? "Saving..." : "Save"}
                        </button>
                    ) : null}
                </form>
            )}
            <Problem>{error}</Problem>
        </li>
    );
}

type DestinationsProps = {
    project: Project;
    settings: AlertSettings;
    role: Role;
    onChanged: () => void;
};

function Destinations({ project, settings, role, onChanged }: DestinationsProps) {
    return (
        <>
            <div className="flex flex-col gap-4">
                <Label>Slack</Label>
                {settings.slack === null ? (
                    role === "ADMIN" ? (
                        <ConnectSlack project={project} onChanged={onChanged} />
                    ) : (
                        <Text>Not connected. An admin of this organization can connect it.</Text>
                    )
                ) : (
                    <ConnectedSlack
                        project={project}
                        slack={settings.slack}
                        role={role}
                        onChanged={onChanged}
                    />
                )}
            </div>
            <div className="flex flex-col gap-4">
                <Label>Email</Label>
                {settings.email.available ? (
                    <EmailAlerts
                        project={project}
                        subscribed={settings.email.subscribed}
                        canTest={role !== "VIEWER"}
                        onChanged={onChanged}
                    />
                ) : (
                    <Text>This server can't send email, so alerts only go to Slack.</Text>
                )}
            </div>
        </>
    );
}

function Text({ children }: { children: ReactNode }) {
    return <p className="text-[13px] leading-[1.7] text-fg-2">{children}</p>;
}

function ConnectSlack({ project, onChanged }: { project: Project; onChanged: () => void }) {
    const [url, setUrl] = useState("");
    const { busy, error, run } = useAction(onChanged);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        await run(() => connectSlack(project.organizationId, project.projectId, url.trim()));
    }

    return (
        <form onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
            <Text>
                Slack gives you a secret link that posts to one channel, called an incoming webhook.{" "}
                <a
                    href={SLACK_GUIDE}
                    target="_blank"
                    rel="noreferrer"
                    className="text-accent-text underline underline-offset-4"
                >
                    Create one in Slack
                </a>
                , then paste it here. Visor stores it encrypted and never shows it again.
            </Text>
            <div className="flex flex-col gap-2">
                <label htmlFor="slack-url" className="label">
                    Webhook link
                </label>
                <input
                    id="slack-url"
                    type="password"
                    autoComplete="off"
                    required
                    maxLength={300}
                    placeholder="https://hooks.slack.com/services/..."
                    value={url}
                    onChange={(event) => setUrl(event.target.value)}
                    className={FIELD_CLASS}
                />
            </div>
            <Problem>{error}</Problem>
            <button
                type="submit"
                disabled={busy || url.trim() === ""}
                className="self-start bg-accent px-[22px] py-[13px] text-sm font-semibold text-accent-fg disabled:opacity-60"
            >
                {busy ? "Connecting..." : "Connect Slack"}
            </button>
        </form>
    );
}

function ConnectedSlack({
    project,
    slack,
    role,
    onChanged,
}: {
    project: Project;
    slack: NonNullable<AlertSettings["slack"]>;
    role: Role;
    onChanged: () => void;
}) {
    const [confirming, setConfirming] = useState(false);
    const { busy, error, run } = useAction(onChanged);

    return (
        <div className="flex flex-col gap-4 border border-line bg-panel px-5 py-4">
            <span className="flex items-center gap-2.5 text-sm text-fg">
                <span
                    aria-hidden="true"
                    className={cx("size-2", slack.error === null ? "bg-good" : "bg-critical")}
                />
                {slack.error === null ? "Connected" : "Not working"}
                <span className="text-xs text-muted">link ends in {slack.ending}</span>
            </span>
            {slack.error === null ? null : (
                <Problem>{`The last message didn't arrive. ${slack.error}`}</Problem>
            )}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                {role === "VIEWER" ? null : (
                    <TestButton
                        project={project}
                        channel="SLACK"
                        shownError={slack.error}
                        onDone={onChanged}
                    />
                )}
                {role !== "ADMIN" ? null : confirming ? (
                    <span className="flex items-center gap-3">
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                                void run(() =>
                                    disconnectSlack(project.organizationId, project.projectId),
                                )
                            }
                            className="text-xs text-critical disabled:opacity-60"
                        >
                            {busy ? "Disconnecting..." : "Confirm"}
                        </button>
                        <button
                            type="button"
                            onClick={() => setConfirming(false)}
                            className={LINK_BUTTON}
                        >
                            Cancel
                        </button>
                    </span>
                ) : (
                    <button
                        type="button"
                        onClick={() => setConfirming(true)}
                        className={LINK_BUTTON}
                    >
                        Disconnect
                    </button>
                )}
            </div>
            <Problem>{error}</Problem>
        </div>
    );
}

function EmailAlerts({
    project,
    subscribed,
    canTest,
    onChanged,
}: {
    project: Project;
    subscribed: boolean;
    canTest: boolean;
    onChanged: () => void;
}) {
    const { busy, error, run } = useAction(onChanged);

    return (
        <div className="flex flex-col gap-4">
            <label className="flex cursor-pointer items-start gap-3 text-[13px] leading-[1.7] text-fg-2">
                <input
                    type="checkbox"
                    checked={subscribed}
                    disabled={busy}
                    onChange={(event) => {
                        const { checked } = event.target;
                        void run(() =>
                            setEmailAlerts(project.organizationId, project.projectId, checked),
                        );
                    }}
                    className="mt-1 size-4 accent-accent"
                />
                Email me this project's alerts. This only changes your own emails.
            </label>
            {canTest && subscribed ? (
                <TestButton project={project} channel="EMAIL" onDone={onChanged} />
            ) : null}
            <Problem>{error}</Problem>
        </div>
    );
}

function TestButton({
    project,
    channel,
    shownError,
    onDone,
}: {
    project: Project;
    channel: AlertChannel;
    shownError?: string | null;
    onDone: () => void;
}) {
    const [sent, setSent] = useState(false);
    const { busy, error, run } = useAction(onDone);

    async function send() {
        setSent(false);
        setSent(await run(() => sendTestAlert(project.organizationId, project.projectId, channel)));
    }

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
                <button
                    type="button"
                    disabled={busy}
                    onClick={() => void send()}
                    className="border border-line-strong px-4 py-2 text-xs text-fg disabled:opacity-60"
                >
                    {busy ? "Sending..." : "Send test alert"}
                </button>
                <span role="status" className="text-xs text-good">
                    {sent ? `Sent. Check ${channel === "SLACK" ? "Slack" : "your inbox"}.` : ""}
                </span>
            </div>
            <Problem>{error === shownError ? undefined : error}</Problem>
        </div>
    );
}

function History({ project, history }: { project: Project; history: AlertHistoryItem[] }) {
    const now = useNow(30_000);

    return (
        <div className="flex flex-col gap-4">
            <Label>Past alerts</Label>
            {history.length === 0 ? (
                <div className="flex flex-col gap-2 border border-line bg-panel px-5 py-4">
                    <span className="text-sm text-fg">No alerts yet</span>
                    <Text>They are listed here even if Slack isn't connected.</Text>
                </div>
            ) : (
                <ul className="flex flex-col border border-line bg-panel">
                    {history.map((alert) => (
                        <HistoryRow key={alert.id} project={project} alert={alert} now={now} />
                    ))}
                </ul>
            )}
        </div>
    );
}

function HistoryRow({
    project,
    alert,
    now,
}: {
    project: Project;
    alert: AlertHistoryItem;
    now: number;
}) {
    const detail = historyDetail(alert);
    const hidden = (alert.issueCount ?? 0) - alert.issues.length;

    return (
        <li className="flex flex-col gap-2 border-b border-line px-5 py-4 text-[13px] last:border-b-0">
            <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <span className="text-sm text-fg">{historyTitle(alert)}</span>
                <span className="text-xs text-muted">
                    <TimeAgo at={alert.startedAt} now={now} />
                    {detail === undefined ? null : alert.endedAt === null ? (
                        <span className="text-critical">, still happening</span>
                    ) : (
                        `, lasted ${lasted(alert.startedAt, alert.endedAt)}`
                    )}
                </span>
            </span>
            {detail === undefined ? null : <span className="text-fg-2">{detail}</span>}
            {alert.issues.map((issue) => (
                <Link
                    key={issue.id}
                    to={issuePath(
                        project.organizationId,
                        project.projectId,
                        issue.id,
                        DEFAULT_RANGE,
                    )}
                    className="line-clamp-2 break-words text-fg-2 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-focus"
                >
                    <span className="text-critical">{issue.type}</span>{" "}
                    {issue.message === "" ? "(no message)" : issue.message}
                </Link>
            ))}
            {hidden > 0 ? <span className="text-xs text-muted">and {hidden} more</span> : null}
        </li>
    );
}
