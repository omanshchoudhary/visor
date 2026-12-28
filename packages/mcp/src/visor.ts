import type { z } from "zod";

export type Visor = {
    url: string;
    key: string;
};

const TIMEOUT_MS = 30_000;

function reasonIn(body: unknown): string {
    if (typeof body === "object" && body !== null && "error" in body) {
        return String(body.error);
    }
    return "no reason given";
}

export async function askVisor<T>(visor: Visor, path: string, shape: z.ZodType<T>): Promise<T> {
    const response = await fetch(`${visor.url}/api/read${path}`, {
        headers: { Authorization: `Bearer ${visor.key}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => {
        throw new Error(
            `Can't reach Visor at ${visor.url}. Check VISOR_URL and that the server is running.`,
        );
    });
    const body: unknown = await response.json().catch(() => null);

    // fetch leaves the key behind when it follows a redirect to another address
    if (response.status === 401 && response.redirected) {
        throw new Error(
            `${visor.url} redirects to ${new URL(response.url).origin}. Set VISOR_URL to that address.`,
        );
    }
    if (response.status === 401) {
        throw new Error("Visor rejected the read key. It may be wrong or revoked.");
    }
    if (!response.ok) {
        throw new Error(`Visor answered ${response.status}: ${reasonIn(body)}`);
    }

    const answer = shape.safeParse(body);
    if (!answer.success) {
        throw new Error(
            `Unexpected answer from ${visor.url}. Check that VISOR_URL is your Visor server and that it is up to date.`,
        );
    }

    return answer.data;
}
