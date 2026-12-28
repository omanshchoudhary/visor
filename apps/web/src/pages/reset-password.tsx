import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router";

import { Wordmark } from "@visorhq/ui";

import { api, endSession } from "../api/client.ts";
import { FIELD_CLASS, errorMessage } from "../components/ui.ts";

export function ResetPassword() {
    const location = useLocation();
    const navigate = useNavigate();
    const token = new URLSearchParams(location.search).get("token");

    const [password, setPassword] = useState("");
    const [error, setError] = useState<string | undefined>(undefined);
    const [submitting, setSubmitting] = useState(false);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (token === null) {
            return;
        }

        setError(undefined);
        setSubmitting(true);

        try {
            await api.post("/auth/reset-password", { token, password });
            // the server just signed out every device
            endSession();
            await navigate("/login", { replace: true, state: { reset: true } });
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
                    Choose a new password
                </h1>
                {token === null ? (
                    <p className="text-sm leading-[1.75] text-fg-2">
                        This reset link is incomplete. Open the link in your email again, or{" "}
                        <Link
                            to="/forgot-password"
                            className="text-fg underline underline-offset-4"
                        >
                            request a new one
                        </Link>
                        .
                    </p>
                ) : (
                    <form
                        onSubmit={(event) => void onSubmit(event)}
                        className="flex flex-col gap-4"
                    >
                        <div className="flex flex-col gap-2">
                            <label htmlFor="password" className="label">
                                New password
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
                                <Link
                                    to="/forgot-password"
                                    className="mt-1.5 block w-fit text-fg underline underline-offset-4"
                                >
                                    Request a new link
                                </Link>
                            </p>
                        )}
                        <button
                            type="submit"
                            disabled={submitting}
                            className="bg-accent px-[22px] py-[13px] text-sm font-semibold text-accent-fg disabled:opacity-60"
                        >
                            {submitting ? "Saving..." : "Save password"}
                        </button>
                    </form>
                )}
                <p className="text-[13px] text-fg-2">
                    <Link to="/login" className="text-fg underline underline-offset-4">
                        Back to sign in
                    </Link>
                </p>
            </div>
        </main>
    );
}
