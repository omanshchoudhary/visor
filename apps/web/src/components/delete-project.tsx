import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router";

import { ApiError } from "../api/client.ts";
import { deleteProject } from "../api/projects.ts";
import type { Project } from "../api/projects.ts";
import { FIELD_CLASS, errorMessage } from "./ui.ts";

const DANGER_BUTTON =
    "self-start border border-critical px-[22px] py-[13px] text-sm text-critical disabled:opacity-60";

function problemText(caught: unknown): string {
    return caught instanceof ApiError && caught.status < 500
        ? errorMessage(caught)
        : "Something went wrong. Part of the project may still be there. Try again.";
}

function ConfirmDelete({ project, onCancel }: { project: Project; onCancel: () => void }) {
    const navigate = useNavigate();
    const [typed, setTyped] = useState("");
    const [deleting, setDeleting] = useState(false);
    const [error, setError] = useState<string | undefined>(undefined);
    const inputRef = useRef<HTMLInputElement>(null);
    const leftRef = useRef(false);

    useEffect(() => {
        leftRef.current = false;
        inputRef.current?.focus();

        return () => {
            leftRef.current = true;
        };
    }, []);

    async function onSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError(undefined);
        setDeleting(true);

        try {
            await deleteProject(project.organizationId, project.id);
        } catch (caught) {
            // someone else deleted it first
            if (!(caught instanceof ApiError && caught.status === 404)) {
                setError(problemText(caught));
                setDeleting(false);
                inputRef.current?.focus();
                return;
            }
        }

        if (leftRef.current) return;
        await navigate(`/orgs/${project.organizationId}`, {
            replace: true,
            state: { deletedProject: project.name },
        });
    }

    return (
        <form
            onSubmit={(event) => void onSubmit(event)}
            className="flex max-w-[420px] flex-col gap-4"
        >
            <div className="flex flex-col gap-2">
                <label htmlFor="delete-name" className="text-[13px] leading-[1.7] text-fg-2">
                    Type{" "}
                    <span className="font-semibold break-words whitespace-pre-wrap text-fg">
                        {project.name}
                    </span>{" "}
                    to confirm
                </label>
                <input
                    ref={inputRef}
                    id="delete-name"
                    type="text"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    readOnly={deleting}
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                    className={FIELD_CLASS}
                />
            </div>
            {error === undefined ? null : (
                <p role="alert" className="text-[13px] leading-[1.7] text-critical">
                    {error}
                </p>
            )}
            <div className="flex flex-wrap gap-3">
                <button
                    type="submit"
                    disabled={deleting || typed.trim() !== project.name}
                    className={DANGER_BUTTON}
                >
                    {deleting ? "Deleting..." : "Delete forever"}
                </button>
                {deleting ? null : (
                    <button
                        type="button"
                        onClick={onCancel}
                        className="border border-line-strong px-[22px] py-[13px] text-sm text-fg"
                    >
                        Cancel
                    </button>
                )}
            </div>
            <p role="status" className="text-[13px] leading-[1.7] text-fg-2 empty:hidden">
                {deleting ? "This can take a minute if the project has a lot of data." : null}
            </p>
        </form>
    );
}

export function DeleteProject({ project }: { project: Project }) {
    const [confirming, setConfirming] = useState(false);
    const buttonRef = useRef<HTMLButtonElement>(null);

    function onCancel() {
        flushSync(() => setConfirming(false));
        buttonRef.current?.focus();
    }

    return (
        <section
            aria-labelledby="delete-title"
            className="flex flex-col gap-5 border-t border-line pt-10"
        >
            <div className="flex flex-col gap-3">
                <h2 id="delete-title" className="label">
                    Delete project
                </h2>
                <p className="max-w-[620px] text-[13px] leading-[1.7] text-fg-2">
                    This deletes the project with all its requests, errors, alerts, deploys and API
                    keys. It can't be undone. Apps still sending with its keys will be refused.
                </p>
            </div>
            {confirming ? (
                <ConfirmDelete project={project} onCancel={onCancel} />
            ) : (
                <button
                    ref={buttonRef}
                    type="button"
                    onClick={() => setConfirming(true)}
                    className={DANGER_BUTTON}
                >
                    Delete project
                </button>
            )}
        </section>
    );
}
