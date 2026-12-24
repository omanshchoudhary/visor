const WEBHOOK_URL =
    /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/;
const TIMEOUT_MS = 10_000;

export class DeliveryError extends Error {
    readonly permanent: boolean;

    constructor(message: string, permanent: boolean, cause?: unknown) {
        super(message, { cause });
        this.name = "DeliveryError";
        this.permanent = permanent;
    }
}

export function isSlackWebhook(url: string): boolean {
    return url.length <= 300 && WEBHOOK_URL.test(url);
}

// otherwise an error message holding <!channel> would ping everyone
export function escapeSlack(text: string): string {
    return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export async function postToSlack(url: string, text: string): Promise<void> {
    let status: number;

    try {
        const response = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text, unfurl_links: false }),
            redirect: "error",
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        await response.body?.cancel();
        status = response.status;
    } catch (error) {
        throw new DeliveryError("Slack didn't answer.", false, error);
    }

    if (status === 200) return;

    if (status === 429 || status === 408 || status >= 500) {
        throw new DeliveryError(`Slack is having trouble (it answered ${status}).`, false);
    }

    throw new DeliveryError(
        "Slack no longer accepts this link. Create a new one and connect it again.",
        true,
    );
}
