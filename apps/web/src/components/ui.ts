import { ApiError } from "../api/client.ts";

export const FIELD_CLASS =
    "border border-line bg-surface px-3.5 py-2.5 text-sm text-fg outline-none placeholder:text-muted focus:border-focus";

export function errorMessage(caught: unknown): string {
    if (!(caught instanceof ApiError)) return "Something went wrong";

    return caught.message === "Forbidden"
        ? "Your role doesn't allow this. If it was changed just now, reload the page."
        : caught.message;
}
