import type { DeployMark } from "../api/deploys.ts";
import { shortVersion } from "../metrics/deploys.ts";

export function VersionLink({ deploy }: { deploy: Pick<DeployMark, "version" | "url"> }) {
    const text = shortVersion(deploy.version);

    if (deploy.url === null) {
        return (
            <span title={deploy.version} className="break-all text-fg">
                {text}
            </span>
        );
    }

    return (
        <a
            href={deploy.url}
            title={deploy.version}
            target="_blank"
            rel="noreferrer"
            className="break-all text-accent-text underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-focus"
        >
            {text}
        </a>
    );
}
