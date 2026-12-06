import { ApiError } from "../api/client.ts";

export const FIELD_CLASS =
    "border border-line bg-surface px-3.5 py-2.5 text-sm text-fg outline-none placeholder:text-muted focus:border-line-strong";

export function errorMessage(caught: unknown): string {
    return caught instanceof ApiError ? caught.message : "Something went wrong";
}
