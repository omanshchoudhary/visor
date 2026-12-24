import { useState } from "react";
import type { FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";

import { Wordmark } from "@visorhq/ui";

import { api } from "../api/client.ts";
import { useAuth } from "../auth/context.ts";
import { FIELD_CLASS, errorMessage } from "../components/ui.ts";

const DEMO_INSTANCE = import.meta.env.VITE_DEMO_INSTANCE === "true";

export function Register() {
    const { user, login } = useAuth();
    const location = useLocation();
    const navigate = useNavigate();
    const state = location.state as {
        from?: { pathname?: string; search?: string };
    } | null;
    const from = `${state?.from?.pathname ?? "/"}${state?.from?.search ?? ""}`;
    const inviteToken =
        state?.from?.pathname === "/invites/accept"
            ? (new URLSearchParams(state.from.search).get("token") ?? undefined)
            : undefined;

    const [name, setName] = useState("");
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [error, setError] = useState<string | undefined>(undefined);
    const [submitting, setSubmitting] = useState(false);

    if (user !== null) {
        return <Navigate to={from} replace />;
    }

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError(undefined);
        setSubmitting(true);

        try {
            await api.post("/auth/register", { email, name, password, inviteToken });
            await login(email, password);
            await navigate(from, { replace: true });
        } catch (caught) {
            setError(errorMessage(caught));
            setSubmitting(false);
        }
    }

    return (
        <main className="flex min-h-screen items-center justify-center bg-bg px-5">
            <div className="flex w-full max-w-[360px] flex-col gap-7">
                <Wordmark />
                <h1 className="font-display text-[28px] leading-tight font-bold tracking-[-0.02em] text-fg">
                    Create an account
                </h1>
                {DEMO_INSTANCE && (
                    <p className="border border-line-strong bg-panel px-4 py-3 text-xs leading-[1.6] text-fg-2">
                        This is a free demo of Visor. It's slow, can't send email, and its data may
                        be wiped. Don't point production apps at it.{" "}
                        <a
                            href="https://github.com/omanshchoudhary/visor#readme"
                            className="text-fg underline underline-offset-4"
                        >
                            Self-host Visor
                        </a>{" "}
                        for real use.
                    </p>
                )}
                <form onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
                    <div className="flex flex-col gap-2">
                        <label htmlFor="name" className="label">
                            Name
                        </label>
                        <input
                            id="name"
                            type="text"
                            autoComplete="name"
                            required
                            maxLength={100}
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                            className={FIELD_CLASS}
                        />
                    </div>
                    <div className="flex flex-col gap-2">
                        <label htmlFor="email" className="label">
                            Email
                        </label>
                        <input
                            id="email"
                            type="email"
                            autoComplete="email"
                            required
                            value={email}
                            onChange={(event) => setEmail(event.target.value)}
                            className={FIELD_CLASS}
                        />
                    </div>
                    <div className="flex flex-col gap-2">
                        <label htmlFor="password" className="label">
                            Password
                        </label>
                        <input
                            id="password"
                            type="password"
                            autoComplete="new-password"
                            required
                            minLength={8}
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                            className={FIELD_CLASS}
                        />
                        <span className="text-xs text-muted">At least 8 characters.</span>
                    </div>
                    {error === undefined ? null : (
                        <p role="alert" className="text-[13px] text-critical">
                            {error}
                        </p>
                    )}
                    <button
                        type="submit"
                        disabled={submitting}
                        className="bg-accent px-[22px] py-[13px] text-sm font-semibold text-accent-fg disabled:opacity-60"
                    >
                        {submitting ? "Creating..." : "Create account"}
                    </button>
                </form>
                <p className="text-[13px] text-fg-2">
                    Already have one?{" "}
                    <Link
                        to="/login"
                        state={{ from: state?.from }}
                        className="text-fg underline underline-offset-4"
                    >
                        Sign in
                    </Link>
                </p>
            </div>
        </main>
    );
}
