import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Link, useLocation, useOutletContext, useParams } from "react-router";

import { Label } from "@visorhq/ui";

import {
    createInvite,
    getOrganization,
    listInvites,
    listMembers,
    revokeInvite,
} from "../api/organizations.ts";
import type { Invite, Member, Organization, Role } from "../api/organizations.ts";
import { createProject, listProjects } from "../api/projects.ts";
import type { Project } from "../api/projects.ts";
import { Spinner } from "../components/spinner.tsx";
import { Split } from "../components/split.tsx";
import { FIELD_CLASS, errorMessage } from "../components/ui.ts";

type CreateProjectProps = {
    organizationId: string;
    onCreated: (created: Project) => void;
    hideLabel?: boolean;
};

function CreateProject({ organizationId, onCreated, hideLabel = false }: CreateProjectProps) {
    const [name, setName] = useState("");
    const [error, setError] = useState<string | undefined>(undefined);
    const [submitting, setSubmitting] = useState(false);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError(undefined);
        setSubmitting(true);

        try {
            onCreated(await createProject(organizationId, name.trim()));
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
                <label htmlFor="project-name" className={hideLabel ? "sr-only" : "label"}>
                    Project name
                </label>
                <input
                    id="project-name"
                    type="text"
                    required
                    maxLength={100}
                    placeholder="shop-api"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    className={FIELD_CLASS}
                />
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
                {submitting ? "Creating..." : "Create project"}
            </button>
        </form>
    );
}

type InviteMemberProps = {
    organizationId: string;
    onInvited: (invite: Invite) => void;
};

function InviteMember({ organizationId, onInvited }: InviteMemberProps) {
    const [email, setEmail] = useState("");
    const [role, setRole] = useState<Role>("MEMBER");
    const [error, setError] = useState<string | undefined>(undefined);
    const [submitting, setSubmitting] = useState(false);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError(undefined);
        setSubmitting(true);

        try {
            onInvited(await createInvite(organizationId, email.trim(), role));
            setEmail("");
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
                <label htmlFor="invite-email" className="label">
                    Email address
                </label>
                <input
                    id="invite-email"
                    type="email"
                    required
                    placeholder="teammate@company.com"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    className={FIELD_CLASS}
                />
            </div>
            <div className="flex flex-col gap-2">
                <label htmlFor="invite-role" className="label">
                    Role
                </label>
                <select
                    id="invite-role"
                    value={role}
                    onChange={(event) => {
                        const selected = event.target.value;
                        if (
                            selected === "ADMIN" ||
                            selected === "MEMBER" ||
                            selected === "VIEWER"
                        ) {
                            setRole(selected);
                        }
                    }}
                    className={FIELD_CLASS}
                >
                    <option value="MEMBER">Member</option>
                    <option value="ADMIN">Admin</option>
                    <option value="VIEWER">Viewer</option>
                </select>
            </div>
            {error === undefined ? null : (
                <p role="alert" className="text-[13px] text-critical">
                    {error}
                </p>
            )}
            <button
                type="submit"
                disabled={submitting || email.trim() === ""}
                className="self-start bg-accent px-[22px] py-[13px] text-sm font-semibold text-accent-fg disabled:opacity-60"
            >
                {submitting ? "Sending..." : "Send invite"}
            </button>
        </form>
    );
}

function focusOnMount(element: HTMLElement | null) {
    element?.focus();
}

export function OrganizationPage() {
    const { organizationId } = useParams<{ organizationId: string }>();

    if (organizationId === undefined) {
        return null;
    }

    return <OrganizationPageContent key={organizationId} organizationId={organizationId} />;
}

function OrganizationPageContent({ organizationId }: { organizationId: string }) {
    const state = useLocation().state as { deletedProject?: string } | null;
    const { onProjectCreated } = useOutletContext<{ onProjectCreated: () => void }>();

    const [organization, setOrganization] = useState<Organization | undefined>(undefined);
    const [projects, setProjects] = useState<Project[] | undefined>(undefined);
    const [members, setMembers] = useState<Member[] | undefined>(undefined);
    const [invites, setInvites] = useState<Invite[] | undefined>(undefined);
    const [loadedOrganizationId, setLoadedOrganizationId] = useState<string | undefined>(undefined);
    const [error, setError] = useState<{ organizationId: string; message: string } | undefined>(
        undefined,
    );
    const [inviteError, setInviteError] = useState<
        { organizationId: string; message: string } | undefined
    >(undefined);
    const [revokingInviteIds, setRevokingInviteIds] = useState<string[]>([]);
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        const interval = window.setInterval(() => setNow(Date.now()), 60_000);

        return () => {
            window.clearInterval(interval);
        };
    }, []);

    useEffect(() => {
        let ignore = false;

        async function load(id: string) {
            try {
                const [found, projectList, memberList] = await Promise.all([
                    getOrganization(id),
                    listProjects(id),
                    listMembers(id),
                ]);
                if (!ignore) {
                    setOrganization(found);
                    setProjects(projectList);
                    setMembers(memberList);
                }

                if (found.role === "ADMIN") {
                    const inviteList = await listInvites(id);
                    if (!ignore) {
                        setInvites(inviteList);
                    }
                } else if (!ignore) {
                    setInvites([]);
                }

                if (!ignore) {
                    setError(undefined);
                    setLoadedOrganizationId(id);
                }
            } catch (caught) {
                if (!ignore) {
                    setError({ organizationId: id, message: errorMessage(caught) });
                }
            }
        }

        void load(organizationId);

        return () => {
            ignore = true;
        };
    }, [organizationId]);

    function onCreated(created: Project) {
        setProjects((current) => [...(current ?? []), created]);
        onProjectCreated();
    }

    function onInvited(invite: Invite) {
        setInvites((current) => [
            invite,
            ...(current ?? []).filter(
                (existing) => existing.email.toLowerCase() !== invite.email.toLowerCase(),
            ),
        ]);
    }

    async function onRevoke(inviteId: string) {
        setInviteError(undefined);
        setRevokingInviteIds((current) => [...current, inviteId]);

        try {
            await revokeInvite(organizationId, inviteId);
            setInvites((current) => current?.filter((invite) => invite.id !== inviteId));
        } catch (caught) {
            setInviteError({ organizationId, message: errorMessage(caught) });
        } finally {
            setRevokingInviteIds((current) => current.filter((id) => id !== inviteId));
        }
    }

    if (error !== undefined && error.organizationId === organizationId) {
        return (
            <>
                <h1 className="sr-only">Organization</h1>
                <p role="alert" className="text-[13px] text-critical">
                    {error.message}
                </p>
            </>
        );
    }

    if (
        loadedOrganizationId !== organizationId ||
        organization === undefined ||
        projects === undefined ||
        members === undefined ||
        (organization.role === "ADMIN" && invites === undefined)
    ) {
        return (
            <>
                <h1 className="sr-only">Organization</h1>
                <Spinner label="Loading organization..." />
            </>
        );
    }

    const pendingInvites = invites ?? [];

    return (
        <section className="flex flex-col gap-10">
            <div className="flex flex-col gap-3">
                <Label>{organization.role}</Label>
                <h1 className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em] break-words text-fg">
                    {organization.name}
                </h1>
                {state?.deletedProject === undefined ? null : (
                    <p
                        ref={focusOnMount}
                        role="status"
                        tabIndex={-1}
                        className="text-[13px] leading-[1.7] break-words text-fg-2 outline-none"
                    >
                        {state.deletedProject} was deleted.
                    </p>
                )}
            </div>
            {projects.length === 0 ? (
                <div className="flex flex-col gap-7">
                    <p className="max-w-[520px] text-sm leading-[1.75] text-fg-2">
                        {organization.role === "VIEWER"
                            ? "No projects yet. An admin or member of this organization can create one."
                            : "No projects yet. A project is one API, and it gets its own ingest key."}
                    </p>
                    {organization.role === "VIEWER" ? null : (
                        <CreateProject
                            key={organizationId}
                            organizationId={organizationId}
                            onCreated={onCreated}
                        />
                    )}
                </div>
            ) : (
                <Split
                    aside={
                        organization.role === "VIEWER" ? null : (
                            <div className="flex flex-col gap-4">
                                <Label>New project</Label>
                                <CreateProject
                                    key={organizationId}
                                    organizationId={organizationId}
                                    onCreated={onCreated}
                                    hideLabel
                                />
                            </div>
                        )
                    }
                >
                    <div className="flex flex-col gap-4">
                        <Label>Projects</Label>
                        <ul className="flex flex-col border-t border-line">
                            {projects.map((project) => (
                                <li
                                    key={project.id}
                                    className="flex items-center justify-between gap-6 border-b border-line py-3.5"
                                >
                                    <Link
                                        to={`/orgs/${organizationId}/projects/${project.id}`}
                                        className="-my-3.5 min-w-0 py-3.5 text-sm break-words text-fg underline-offset-4 hover:underline"
                                    >
                                        {project.name}
                                    </Link>
                                    <span className="shrink-0 text-xs text-muted">
                                        {new Date(project.createdAt).toLocaleDateString()}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    </div>
                </Split>
            )}
            <Split
                aside={
                    organization.role === "ADMIN" ? (
                        <div className="flex flex-col gap-4">
                            <Label>Invite a member</Label>
                            <InviteMember
                                key={organizationId}
                                organizationId={organizationId}
                                onInvited={onInvited}
                            />
                        </div>
                    ) : null
                }
            >
                <div className="flex flex-col gap-4">
                    <Label>Members</Label>
                    <ul className="flex flex-col border-t border-line">
                        {members.map((member) => (
                            <li
                                key={member.userId}
                                className="flex items-center justify-between gap-6 border-b border-line py-3.5"
                            >
                                <span className="flex min-w-0 flex-col break-words">
                                    <span className="text-sm text-fg">{member.name}</span>
                                    <span className="text-xs text-muted">{member.email}</span>
                                </span>
                                <Label className="shrink-0 text-fg-2">{member.role}</Label>
                            </li>
                        ))}
                    </ul>
                </div>
                {organization.role === "ADMIN" ? (
                    <div className="flex flex-col gap-4">
                        <Label>Pending invites</Label>
                        {inviteError?.organizationId !== organizationId ? null : (
                            <p role="alert" className="text-[13px] text-critical">
                                {inviteError.message}
                            </p>
                        )}
                        {pendingInvites.length === 0 ? (
                            <p className="text-sm text-muted">No pending invites.</p>
                        ) : (
                            <ul className="flex flex-col border-t border-line">
                                {pendingInvites.map((invite) => {
                                    const expired = new Date(invite.expiresAt).getTime() < now;

                                    return (
                                        <li
                                            key={invite.id}
                                            className="grid grid-cols-[1fr_auto_auto] items-center gap-x-6 gap-y-2 border-b border-line py-3.5 xl:grid-cols-[minmax(0,1fr)_56px_140px_auto]"
                                        >
                                            <span className="col-span-3 min-w-0 text-sm break-all text-fg xl:col-span-1">
                                                {invite.email}
                                            </span>
                                            <Label className="text-fg-2">{invite.role}</Label>
                                            <span className="text-xs text-muted">
                                                {expired
                                                    ? "expired"
                                                    : `expires ${new Date(invite.expiresAt).toLocaleDateString()}`}
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => void onRevoke(invite.id)}
                                                disabled={revokingInviteIds.includes(invite.id)}
                                                className="-my-2 py-2 text-xs text-critical underline underline-offset-4 disabled:opacity-60"
                                            >
                                                Revoke
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </div>
                ) : null}
            </Split>
        </section>
    );
}
