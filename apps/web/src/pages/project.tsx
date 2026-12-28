import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useParams } from "react-router";

import { Label } from "@visorhq/ui";

import { createApiKey, listApiKeys, revokeApiKey } from "../api/api-keys.ts";
import type { ApiKey, ApiKeyType, CreatedApiKey } from "../api/api-keys.ts";
import { getOrganization } from "../api/organizations.ts";
import type { Role } from "../api/organizations.ts";
import { getProject } from "../api/projects.ts";
import type { Project } from "../api/projects.ts";
import { DeleteProject } from "../components/delete-project.tsx";
import { OverviewDashboard } from "../components/overview-dashboard.tsx";
import { ProjectActivity } from "../components/project-activity.tsx";
import { Spinner } from "../components/spinner.tsx";
import { Split } from "../components/split.tsx";
import { FIELD_CLASS, errorMessage } from "../components/ui.ts";

const COPIED_MS = 2000;

function canListKeys(role: Role | undefined): boolean {
    return role === "ADMIN" || role === "MEMBER";
}

function formatDate(value: string | null): string {
    return value === null ? "never" : new Date(value).toLocaleDateString();
}

function RevealedKey({ created, onDismiss }: { created: CreatedApiKey; onDismiss: () => void }) {
    const [copies, setCopies] = useState(0);
    const box = useRef<HTMLDivElement>(null);

    useEffect(() => {
        box.current?.scrollIntoView({ block: "nearest" });
    }, []);

    useEffect(() => {
        if (copies === 0) return;

        const timer = setTimeout(() => setCopies(0), COPIED_MS);
        return () => clearTimeout(timer);
    }, [copies]);

    async function copy() {
        try {
            await navigator.clipboard.writeText(created.key);
            setCopies((count) => count + 1);
        } catch {
            setCopies(0);
        }
    }

    return (
        <div
            ref={box}
            className="flex max-w-[420px] flex-col gap-4 border border-accent-text bg-panel px-6 py-5"
        >
            <div className="flex flex-col gap-2">
                <Label className="text-accent-text">Copy this key now</Label>
                <p className="text-[13px] leading-[1.7] break-words text-fg-2">
                    This is the only time {created.name} is shown in full. Once you leave this page
                    it can never be read again, only revoked and replaced.
                </p>
            </div>
            <code className="border border-line-strong bg-window px-[18px] py-3.5 text-[13px] break-all text-fg">
                {created.key}
            </code>
            <div className="flex flex-wrap items-center gap-3">
                <button
                    type="button"
                    onClick={() => void copy()}
                    className="bg-accent px-[22px] py-[13px] text-sm font-semibold text-accent-fg"
                >
                    Copy
                </button>
                <button
                    type="button"
                    onClick={onDismiss}
                    className="border border-line-strong px-[22px] py-[13px] text-sm text-fg"
                >
                    Done
                </button>
                <span role="status" className="text-[13px] text-accent-text">
                    {copies === 0 ? "" : "Copied"}
                </span>
            </div>
        </div>
    );
}

type CreateApiKeyProps = {
    organizationId: string;
    projectId: string;
    onCreated: (created: CreatedApiKey) => void;
};

function CreateApiKey({ organizationId, projectId, onCreated }: CreateApiKeyProps) {
    const [name, setName] = useState("");
    const [type, setType] = useState<ApiKeyType>("INGEST");
    const [error, setError] = useState<string | undefined>(undefined);
    const [submitting, setSubmitting] = useState(false);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError(undefined);
        setSubmitting(true);

        try {
            onCreated(await createApiKey(organizationId, projectId, name.trim(), type));
            setName("");
        } catch (caught) {
            setError(errorMessage(caught));
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <form
            onSubmit={(event) => void onSubmit(event)}
            className="flex max-w-[420px] flex-col gap-4"
        >
            <div className="flex flex-col gap-2">
                <label htmlFor="key-name" className="label">
                    Key name
                </label>
                <input
                    id="key-name"
                    type="text"
                    required
                    maxLength={100}
                    placeholder="production"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    className={FIELD_CLASS}
                />
            </div>
            <div className="flex flex-col gap-2">
                <label htmlFor="key-type" className="label">
                    Type
                </label>
                <select
                    id="key-type"
                    value={type}
                    onChange={(event) => setType(event.target.value as ApiKeyType)}
                    className={FIELD_CLASS}
                >
                    <option value="INGEST">Ingest: write only, for the SDK</option>
                    <option value="READ">Read: read only, for your coding agent</option>
                </select>
            </div>
            {error === undefined ? null : (
                <p role="alert" className="text-[13px] text-critical">
                    {error}
                </p>
            )}
            <button
                type="submit"
                disabled={submitting || name.trim() === ""}
                className="self-start bg-accent px-[22px] py-[13px] text-sm font-semibold text-accent-fg disabled:opacity-60"
            >
                {submitting ? "Creating..." : "Create key"}
            </button>
        </form>
    );
}

type ApiKeyRowProps = {
    apiKey: ApiKey;
    canRevoke: boolean;
    onRevoke: () => Promise<void>;
};

function ApiKeyRow({ apiKey, canRevoke, onRevoke }: ApiKeyRowProps) {
    const [confirming, setConfirming] = useState(false);
    const [revoking, setRevoking] = useState(false);

    async function revoke() {
        setRevoking(true);
        try {
            await onRevoke();
        } finally {
            setRevoking(false);
            setConfirming(false);
        }
    }

    return (
        <li className="flex flex-wrap items-center justify-between gap-4 border-b border-line py-3.5">
            <div className="flex min-w-0 flex-col gap-1 break-words">
                <span className="text-sm text-fg">{apiKey.name}</span>
                <span className="text-xs text-muted">
                    {apiKey.keyPrefix}... · Last used {formatDate(apiKey.lastUsedAt)}
                </span>
            </div>
            <div className="flex items-center gap-5">
                <Label className="text-fg-2">{apiKey.type}</Label>
                {apiKey.revokedAt === null ? (
                    !canRevoke ? null : confirming ? (
                        <span className="flex items-center gap-3">
                            <button
                                type="button"
                                disabled={revoking}
                                onClick={() => void revoke()}
                                className="text-xs text-critical disabled:opacity-60"
                            >
                                {revoking ? "Revoking..." : "Confirm"}
                            </button>
                            <button
                                type="button"
                                onClick={() => setConfirming(false)}
                                className="text-xs text-fg-2"
                            >
                                Cancel
                            </button>
                        </span>
                    ) : (
                        <button
                            type="button"
                            onClick={() => setConfirming(true)}
                            className="text-xs text-fg-2 hover:text-fg"
                        >
                            Revoke
                        </button>
                    )
                ) : (
                    <Label className="text-critical">Revoked</Label>
                )}
            </div>
        </li>
    );
}

export function ProjectPage() {
    const { organizationId, projectId } = useParams<{
        organizationId: string;
        projectId: string;
    }>();

    if (organizationId === undefined || projectId === undefined) {
        return null;
    }

    return (
        <ProjectPageContent
            key={`${organizationId}:${projectId}`}
            organizationId={organizationId}
            projectId={projectId}
        />
    );
}

function ProjectPageContent({
    organizationId,
    projectId,
}: {
    organizationId: string;
    projectId: string;
}) {
    const [project, setProject] = useState<Project | undefined>(undefined);
    const [keys, setKeys] = useState<ApiKey[] | undefined>(undefined);
    const [role, setRole] = useState<Role | undefined>(undefined);
    const [created, setCreated] = useState<CreatedApiKey | undefined>(undefined);
    const [error, setError] = useState<string | undefined>(undefined);
    const [keysError, setKeysError] = useState<string | undefined>(undefined);
    const [revokeError, setRevokeError] = useState<string | undefined>(undefined);

    useEffect(() => {
        let ignore = false;

        async function loadKeys(orgId: string, id: string) {
            try {
                const list = await listApiKeys(orgId, id);
                if (!ignore) {
                    setKeys(list);
                }
            } catch (caught) {
                if (!ignore) {
                    setKeysError(errorMessage(caught));
                }
            }
        }

        async function load(orgId: string, id: string) {
            try {
                const [found, organization] = await Promise.all([
                    getProject(orgId, id),
                    getOrganization(orgId).catch(() => undefined),
                ]);
                if (!ignore) {
                    setProject(found);
                    setRole(organization?.role);
                    setError(undefined);
                    if (canListKeys(organization?.role)) void loadKeys(orgId, id);
                }
            } catch (caught) {
                if (!ignore) {
                    setError(errorMessage(caught));
                }
            }
        }

        void load(organizationId, projectId);

        return () => {
            ignore = true;
        };
    }, [organizationId, projectId]);

    async function refreshKeys() {
        if (!canListKeys(role)) return;

        try {
            setKeys(await listApiKeys(organizationId, projectId));
            setKeysError(undefined);
        } catch {
            return;
        }
    }

    function onCreated(key: CreatedApiKey) {
        setCreated(key);
        setKeys((current) => [...(current ?? []), key]);
    }

    async function onRevoke(apiKeyId: string) {
        setRevokeError(undefined);
        try {
            await revokeApiKey(organizationId, projectId, apiKeyId);
            setKeys((current) =>
                current?.map((key) =>
                    key.id === apiKeyId ? { ...key, revokedAt: new Date().toISOString() } : key,
                ),
            );
        } catch (caught) {
            setRevokeError(errorMessage(caught));
        }
    }

    if (error !== undefined) {
        return (
            <>
                <h1 className="sr-only">Project</h1>
                <p role="alert" className="text-[13px] text-critical">
                    {error}
                </p>
            </>
        );
    }

    if (project === undefined) {
        return (
            <>
                <h1 className="sr-only">Project</h1>
                <Spinner label="Loading project..." />
            </>
        );
    }

    const loadingKeys = canListKeys(role) && keys === undefined && keysError === undefined;

    return (
        <section className="flex flex-col gap-10">
            <div className="flex flex-col gap-3">
                <Label>Project</Label>
                <h1 className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em] break-words text-fg">
                    {project.name}
                </h1>
            </div>
            <ProjectActivity
                organizationId={organizationId ?? ""}
                projectId={projectId ?? ""}
                role={role}
                hasIngestKey={
                    loadingKeys
                        ? undefined
                        : (keys ?? []).some(
                              (key) => key.type === "INGEST" && key.revokedAt === null,
                          )
                }
                revealedKey={created?.type === "INGEST" ? created.key : undefined}
                onFirstEvent={() => void refreshKeys()}
            >
                <OverviewDashboard organizationId={organizationId} projectId={projectId} />
            </ProjectActivity>
            {role === undefined ? (
                <p role="alert" className="text-[13px] text-critical">
                    Couldn't load your role in this organization, so some actions are hidden. Reload
                    the page to try again.
                </p>
            ) : role === "VIEWER" ? null : loadingKeys ? (
                <Spinner label="Loading API keys..." />
            ) : (
                <Split
                    aside={
                        role === "ADMIN" ? (
                            <div className="flex flex-col gap-4">
                                <Label>New key</Label>
                                <CreateApiKey
                                    organizationId={organizationId ?? ""}
                                    projectId={projectId ?? ""}
                                    onCreated={onCreated}
                                />
                                {created === undefined ? null : (
                                    <RevealedKey
                                        key={created.id}
                                        created={created}
                                        onDismiss={() => {
                                            setCreated(undefined);
                                        }}
                                    />
                                )}
                            </div>
                        ) : null
                    }
                >
                    {keysError !== undefined ? (
                        <p role="alert" className="text-[13px] text-critical">
                            Couldn't load the API keys: {keysError}
                        </p>
                    ) : keys === undefined || keys.length === 0 ? (
                        <p className="max-w-[520px] text-sm leading-[1.75] text-fg-2">
                            {role === "ADMIN"
                                ? "No keys yet. An ingest key lets the SDK send events. A read key lets your coding agent read this project over MCP."
                                : "No keys yet. An admin of this organization can create one."}
                        </p>
                    ) : (
                        <div className="flex flex-col gap-4">
                            <Label>API keys</Label>
                            {revokeError === undefined ? null : (
                                <p role="alert" className="text-[13px] text-critical">
                                    {revokeError}
                                </p>
                            )}
                            <ul className="flex flex-col border-t border-line">
                                {keys.map((key) => (
                                    <ApiKeyRow
                                        key={key.id}
                                        apiKey={key}
                                        canRevoke={role === "ADMIN"}
                                        onRevoke={() => onRevoke(key.id)}
                                    />
                                ))}
                            </ul>
                        </div>
                    )}
                </Split>
            )}
            {role === "ADMIN" ? <DeleteProject project={project} /> : null}
        </section>
    );
}
