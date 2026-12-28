import { useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";

import { Wordmark } from "@visorhq/ui";

import { api } from "../api/client.ts";
import type { Organization } from "../api/organizations.ts";
import { useAuth } from "../auth/context.ts";
import { PageSpinner } from "../components/spinner.tsx";
import { errorMessage } from "../components/ui.ts";
import { Unreachable } from "../components/unreachable.tsx";

export function AcceptInvite() {
    const { user, isLoading, unreachable } = useAuth();
    const location = useLocation();
    const navigate = useNavigate();
    const token = new URLSearchParams(location.search).get("token");
    const [error, setError] = useState<string | undefined>(undefined);
    const [submitting, setSubmitting] = useState(false);

    if (isLoading) {
        return unreachable ? <Unreachable /> : <PageSpinner label="Checking your session..." />;
    }

    if (user === null && token !== null) {
        return (
            <Navigate
                to="/login"
                replace
                state={{ from: { pathname: location.pathname, search: location.search } }}
            />
        );
    }

    async function accept() {
        if (token === null) {
            return;
        }

        setError(undefined);
        setSubmitting(true);

        try {
            const organization = await api.post<Organization>("/invites/accept", { token });
            await navigate(`/orgs/${organization.id}`, { replace: true });
        } catch (caught) {
            setError(errorMessage(caught));
            setSubmitting(false);
        }
    }

    return (
        <main className="flex min-h-screen items-center justify-center bg-bg px-5">
            <section className="flex w-full max-w-[420px] flex-col gap-6">
                <Wordmark />
                <div className="flex flex-col gap-2">
                    <h1 className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em] text-fg">
                        Accept organization invite
                    </h1>
                    <p className="text-sm leading-[1.75] text-fg-2">
                        {token === null
                            ? "This invite link is incomplete. Open the link in your email again."
                            : "Accept this invite to join the organization."}
                    </p>
                </div>
                {error === undefined ? null : (
                    <p role="alert" className="text-[13px] text-critical">
                        {error}
                        <Link
                            to="/"
                            className="mt-1.5 block w-fit text-fg underline underline-offset-4"
                        >
                            Back to Visor
                        </Link>
                    </p>
                )}
                {token === null ? (
                    <Link to="/" className="text-sm text-fg underline underline-offset-4">
                        Back to Visor
                    </Link>
                ) : (
                    <button
                        type="button"
                        onClick={() => void accept()}
                        disabled={submitting}
                        className="self-start bg-accent px-[22px] py-[13px] text-sm font-semibold text-accent-fg disabled:opacity-60"
                    >
                        {submitting ? "Accepting invite..." : "Accept invite"}
                    </button>
                )}
            </section>
        </main>
    );
}
