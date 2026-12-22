import { scrubAndCut } from "@visorhq/contract";

const FRAME_LIMIT = 50;
const FRAME_LINE = /^\s*at /;

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function rootPattern(root: string): RegExp | undefined {
    const trimmed = root.replace(/[\\/]+$/, "");
    if (trimmed === "") return undefined;

    const posix = trimmed.replace(/\\/g, "/");
    const windows = posix.replace(/\//g, "\\");
    const roots = [...new Set([posix, windows])]
        .sort((left, right) => right.length - left.length)
        .map(escapeRegExp)
        .join("|");

    return new RegExp(`(^\\s*|\\(|\\bat\\s+)(?:file:\\/\\/\\/?)?(?:${roots})[\\\\/]`, "g");
}

export function relativeStack(stack: string, root: string): string {
    if (stack === "") return "";

    const pattern = rootPattern(root);
    const strip = (line: string) => (pattern ? line.replace(pattern, "$1") : line);
    const lines = stack.split(/\r?\n/);
    const firstFrame = lines.findIndex((line) => FRAME_LINE.test(line));
    const header = scrubAndCut(
        (firstFrame === -1 ? lines : lines.slice(0, firstFrame)).join("\n"),
        4000,
    );
    const frames = firstFrame === -1 ? [] : lines.slice(firstFrame, firstFrame + FRAME_LIMIT);
    const scrubbedFrames = frames.map((line) => scrubAndCut(strip(line), 500));

    return [...(header === "" ? [] : [header]), ...scrubbedFrames].join("\n").slice(0, 32000);
}
