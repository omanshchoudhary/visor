import type { DeployMark, DeployReport } from "../api/deploys.ts";
import { KEY_ENV } from "../components/activity-format.ts";

export function shortVersion(version: string): string {
    return /^[0-9a-f]{40}$/i.test(version) ? version.slice(0, 7) : version;
}

// a chart only has room for its own points, so a deploy sits on the point it happened in
export function marksByPoint(
    points: { t: string }[],
    marks: DeployMark[],
): Map<string, DeployMark[]> {
    const byPoint = new Map<string, DeployMark[]>();

    for (const mark of marks) {
        const at = new Date(mark.deployedAt).getTime();
        const point = points.findLast(({ t }) => new Date(t).getTime() <= at);
        if (point !== undefined) byPoint.set(point.t, [...(byPoint.get(point.t) ?? []), mark]);
    }

    return byPoint;
}

export function deployNote(marks: DeployMark[] | undefined): string | undefined {
    if (marks === undefined || marks.length === 0) return undefined;
    if (marks.length > 3) return `${marks.length} deploys`;

    return `${marks.length === 1 ? "Deploy" : "Deploys"} ${marks.map((mark) => shortVersion(mark.version)).join(", ")}`;
}

export type Outcome = { text: string; tone: "bad" | "good" | "neutral" };

export function outcomeOf(
    deploy: Pick<DeployReport, "verdict" | "problems" | "comparedUntil" | "before" | "after">,
): Outcome {
    if (deploy.verdict === "WORSE") {
        const errors = deploy.problems.includes("ERRORS");
        const slow = deploy.problems.includes("SLOW");

        return {
            text: errors && slow ? "More errors and slower" : errors ? "More errors" : "Slower",
            tone: "bad",
        };
    }
    if (deploy.comparedUntil !== null) return { text: "Still comparing", tone: "neutral" };
    if (deploy.verdict === "FINE") return { text: "Looks fine", tone: "good" };
    if (deploy.before === null && deploy.after === null)
        return { text: "No data", tone: "neutral" };

    return { text: "Not enough traffic", tone: "neutral" };
}

export function actionsSnippet(url: string): string {
    return [
        `- name: Tell Visor about the deploy`,
        `  continue-on-error: true`,
        `  env:`,
        `    ${KEY_ENV}: \${{ secrets.${KEY_ENV} }}`,
        `  run: |`,
        `    curl -sSf --max-time 90 "${url}/api/deploys" \\`,
        `      -H "Authorization: Bearer $${KEY_ENV}" \\`,
        `      -H "Content-Type: application/json" \\`,
        `      -d "{\\"version\\":\\"$GITHUB_SHA\\",\\"url\\":\\"$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/commit/$GITHUB_SHA\\"}"`,
    ].join("\n");
}

export function startSnippet(url: string): string {
    return [
        `if (process.env.RENDER_GIT_COMMIT) {`,
        `    fetch("${url}/api/deploys", {`,
        `        method: "POST",`,
        `        headers: {`,
        `            authorization: \`Bearer \${process.env.${KEY_ENV}}\`,`,
        `            "content-type": "application/json",`,
        `        },`,
        `        body: JSON.stringify({ version: process.env.RENDER_GIT_COMMIT }),`,
        `    }).catch(() => {});`,
        `}`,
    ].join("\n");
}
