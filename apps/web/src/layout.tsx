import { useEffect, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import { NavLink, Outlet, useMatch, useNavigate, useSearchParams } from "react-router";

import { Chevron, Label, Wordmark, cx } from "@visorhq/ui";

import { listOrganizations } from "./api/organizations.ts";
import type { Organization } from "./api/organizations.ts";
import { listProjects } from "./api/projects.ts";
import type { Project } from "./api/projects.ts";
import { useAuth } from "./auth/context.ts";
import { ThemeToggle } from "./components/theme-toggle.tsx";
import { DEFAULT_RANGE, parseRange } from "./metrics/format.ts";

type NavItem = { text: string; to: string; end: boolean };

const globalLinks: NavItem[] = [{ text: "Overview", to: "/", end: true }];

type PickerProps = {
    id: string;
    label: string;
    value: string;
    onChange: (event: ChangeEvent<HTMLSelectElement>) => void;
    children: ReactNode;
};

function Picker({ id, label, value, onChange, children }: PickerProps) {
    return (
        <span className="relative flex min-w-0">
            <label htmlFor={id} className="sr-only">
                {label}
            </label>
            <select
                id={id}
                value={value}
                onChange={onChange}
                className="w-full max-w-[220px] min-w-0 cursor-pointer appearance-none truncate border border-line bg-surface py-1.5 pr-8 pl-3 text-[13px] text-fg outline-none hover:border-line-strong focus-visible:border-focus"
            >
                {children}
            </select>
            <Chevron className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-muted" />
        </span>
    );
}

function Switcher({
    organizationId,
    projectId,
    query,
    version,
}: {
    organizationId: string;
    projectId: string | undefined;
    query: string;
    version: number;
}) {
    const navigate = useNavigate();
    const [organizations, setOrganizations] = useState<Organization[]>([]);
    const [projects, setProjects] = useState<{ organizationId: string; list: Project[] }>({
        organizationId,
        list: [],
    });

    useEffect(() => {
        let ignore = false;

        async function load() {
            try {
                const [orgs, list] = await Promise.all([
                    listOrganizations(),
                    listProjects(organizationId),
                ]);
                if (!ignore) {
                    setOrganizations(orgs);
                    setProjects({ organizationId, list });
                }
            } catch {
                if (!ignore) setProjects({ organizationId, list: [] });
            }
        }

        void load();

        return () => {
            ignore = true;
        };
    }, [organizationId, projectId, version]);

    const current = organizations.find((organization) => organization.id === organizationId);
    const list = projects.organizationId === organizationId ? projects.list : [];
    const selected = list.find((project) => project.id === projectId);

    if (current === undefined) {
        return null;
    }

    return (
        <div className="flex min-w-0 items-center gap-2">
            <Picker
                id="switch-organization"
                label="Organization"
                value={organizationId}
                onChange={(event) => void navigate(`/orgs/${event.target.value}`)}
            >
                {organizations.map((organization) => (
                    <option key={organization.id} value={organization.id}>
                        {organization.name}
                    </option>
                ))}
            </Picker>
            <span className="text-muted" aria-hidden="true">
                /
            </span>
            <Picker
                id="switch-project"
                label="Project"
                value={selected?.id ?? ""}
                onChange={(event) =>
                    void navigate(`/orgs/${organizationId}/projects/${event.target.value}${query}`)
                }
            >
                {selected !== undefined ? null : (
                    <option value="" disabled>
                        {list.length === 0 && projectId === undefined
                            ? "No projects"
                            : "Choose a project"}
                    </option>
                )}
                {list.map((project) => (
                    <option key={project.id} value={project.id}>
                        {project.name}
                    </option>
                ))}
            </Picker>
        </div>
    );
}

export function AppLayout() {
    const orgMatch = useMatch("/orgs/:organizationId/*");
    const projectMatch = useMatch("/orgs/:organizationId/projects/:projectId/*");
    const [params] = useSearchParams();
    const { user, logout } = useAuth();
    const [version, setVersion] = useState(0);
    const [signingOut, setSigningOut] = useState(false);
    const [signOutFailed, setSignOutFailed] = useState(false);

    const organizationId = orgMatch?.params.organizationId;
    const projectId = projectMatch?.params.projectId;
    const range = parseRange(params.get("range"));
    const query = range === DEFAULT_RANGE ? "" : `?range=${range}`;

    const links: NavItem[] =
        organizationId !== undefined && projectId !== undefined
            ? [
                  {
                      text: "Overview",
                      to: `/orgs/${organizationId}/projects/${projectId}${query}`,
                      end: true,
                  },
                  {
                      text: "Routes",
                      to: `/orgs/${organizationId}/projects/${projectId}/routes${query}`,
                      end: false,
                  },
                  {
                      text: "Issues",
                      to: `/orgs/${organizationId}/projects/${projectId}/issues${query}`,
                      end: false,
                  },
                  {
                      text: "Deploys",
                      to: `/orgs/${organizationId}/projects/${projectId}/deploys${query}`,
                      end: false,
                  },
                  {
                      text: "Alerts",
                      to: `/orgs/${organizationId}/projects/${projectId}/alerts${query}`,
                      end: false,
                  },
              ]
            : globalLinks;

    async function signOut() {
        if (signingOut) return;
        setSigningOut(true);
        setSignOutFailed(false);

        try {
            await logout();
        } catch {
            setSignOutFailed(true);
            setSigningOut(false);
        }
    }

    return (
        <div className="min-h-screen bg-bg text-fg">
            <header className="flex min-h-16 flex-wrap items-center justify-between gap-x-5 gap-y-3 border-b border-line px-5 py-3 lg:px-10 xl:gap-x-8">
                <div className="flex items-center gap-4">
                    <NavLink to="/" aria-label="Visor home">
                        <Wordmark />
                    </NavLink>
                    <Label className="hidden border-l border-line pl-4 md:inline lg:hidden xl:inline">
                        Dashboard
                    </Label>
                </div>
                {organizationId === undefined ? null : (
                    <div className="order-last w-full min-w-0 lg:order-none lg:w-auto lg:flex-1">
                        <Switcher
                            organizationId={organizationId}
                            projectId={projectId}
                            query={query}
                            version={version}
                        />
                    </div>
                )}
                <div className="contents items-center gap-5 sm:flex xl:gap-6">
                    <nav className="order-1 flex w-full flex-wrap gap-x-4 gap-y-3 text-[13px] text-fg-2 sm:order-none sm:w-auto xl:gap-x-5">
                        {links.map((link) => (
                            <NavLink
                                key={link.text}
                                to={link.to}
                                end={link.end}
                                className={({ isActive }) =>
                                    cx("-my-1.5 py-1.5", isActive ? "text-fg" : "hover:text-fg")
                                }
                            >
                                {link.text}
                            </NavLink>
                        ))}
                    </nav>
                    <div className="flex items-center gap-5 xl:gap-6">
                        <ThemeToggle />
                        <button
                            type="button"
                            aria-disabled={signingOut}
                            title={user === null ? undefined : `Signed in as ${user.email}`}
                            onClick={() => void signOut()}
                            className="-m-1.5 cursor-pointer p-1.5 text-[13px] whitespace-nowrap text-fg-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-focus aria-disabled:opacity-60"
                        >
                            Sign out
                        </button>
                    </div>
                </div>
            </header>
            {signOutFailed ? (
                <p
                    role="alert"
                    className="border-b border-line px-5 py-3 text-[13px] text-critical lg:px-10"
                >
                    Signing out failed. You are still signed in. Try again.
                </p>
            ) : null}
            <main className="px-5 py-8 lg:px-10">
                <Outlet
                    context={{ onProjectCreated: () => setVersion((current) => current + 1) }}
                />
            </main>
        </div>
    );
}
