import { useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router";

import { Wordmark } from "@visorhq/ui";

import { api } from "../api/client.ts";
import { FIELD_CLASS, errorMessage } from "../components/ui.ts";

export function ForgotPassword() {
    const [email, setEmail] = useState("");
    const [error, setError] = useState<string | undefined>(undefined);
    const [sent, setSent] = useState(false);
    const [submitting, setSubmitting] = useState(false);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError(undefined);
        setSubmitting(true);

        try {
            await api.post("/auth/forgot-password", { email });
            setSent(true);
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
                    Reset your password
                </h1>
                {sent ? (
                    <p role="status" className="text-sm leading-[1.75] text-fg-2">
                        If that email has an account, we sent a link.
                    </p>
                ) : (
                    <form
                        onSubmit={(event) => void onSubmit(event)}
                        className="flex flex-col gap-4"
                    >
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
                            {submitting ? "Sending..." : "Send reset link"}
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
