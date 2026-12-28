import { createHash } from "node:crypto";

export type StackFrame = {
    function: string;
    file: string;
    line: number | null;
    column: number | null;
    app: boolean;
};

const FRAME_LINE = /^\s*at\s+(.*)$/;
const AS_ALIAS = /\s+\[as [^\]]+\]/;
const UNNAMED = "<anonymous>";
const PROMISE_INDEX = /^index \d+$/; // Promise.all says which item failed where the file goes

function isAppFile(file: string): boolean {
    // built-ins like JSON.parse have no file
    if (file.length === 0 || file === "native" || file === UNNAMED) return false;
    if (file.startsWith("/")) return false;
    if (/^[A-Za-z]:[\\/]/.test(file)) return false;
    if (file.startsWith("node:") || file.startsWith("file:") || file.startsWith("internal/")) {
        return false;
    }

    return !file.split(/[\\/]/).includes("node_modules");
}

function parseLocation(location: string): Pick<StackFrame, "file" | "line" | "column"> {
    if (PROMISE_INDEX.test(location)) return { file: UNNAMED, line: null, column: null };

    const withColumn = /^(.*):(\d+):(\d+)$/.exec(location);

    if (
        withColumn?.[1] !== undefined &&
        withColumn[2] !== undefined &&
        withColumn[3] !== undefined
    ) {
        return {
            file: withColumn[1],
            line: Number(withColumn[2]),
            column: Number(withColumn[3]),
        };
    }

    const withLine = /^(.*):(\d+)$/.exec(location);

    if (
        withLine?.[1] !== undefined &&
        withLine[2] !== undefined &&
        !/^[A-Za-z]$/.test(withLine[1])
    ) {
        return { file: withLine[1], line: Number(withLine[2]), column: null };
    }

    return { file: location, line: null, column: null };
}

function looksLikeLocation(value: string): boolean {
    if (value === "native") return true;
    if (value.startsWith("node:") || value.startsWith("file:") || value.startsWith("internal/")) {
        return true;
    }
    if (value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value)) return true;

    return /:\d+(?::\d+)?$/.test(value);
}

function parseFrame(rest: string): StackFrame {
    const body = rest.startsWith("async ") ? rest.slice("async ".length) : rest;
    let functionName: string;
    let location: string;
    const paren = body.lastIndexOf(" (");

    if (paren !== -1 && body.endsWith(")")) {
        functionName = body.slice(0, paren);
        location = body.slice(paren + 2, -1);
    } else if (looksLikeLocation(body)) {
        functionName = "";
        location = body;
    } else {
        functionName = body;
        location = "";
    }

    functionName = functionName.replace(AS_ALIAS, "").trim();
    if (functionName.length === 0) functionName = UNNAMED;

    const { file, line, column } = parseLocation(location);

    return { function: functionName, file, line, column, app: isAppFile(file) };
}

export function parseStack(stack: string): StackFrame[] {
    const frames: StackFrame[] = [];

    for (const line of stack.split("\n")) {
        const match = FRAME_LINE.exec(line);
        const rest = match?.[1];
        if (rest === undefined) continue;
        frames.push(parseFrame(rest));
    }

    return frames;
}

function normalizeMessage(message: string): string {
    return message
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
        .replace(/0x[0-9a-f]+/gi, "<hex>")
        .replace(/\d+/g, "<n>");
}

function frameKey(frame: StackFrame): string {
    return `${frame.function}@${frame.file}`;
}

// handlers written inside app.get() have no name, so in one file they all look the same
function nameAround(top: StackFrame, frames: StackFrame[]): string | undefined {
    return frames.find((frame) => frame.file === top.file && !frame.function.endsWith(UNNAMED))
        ?.function;
}

export function fingerprintOf(
    type: string,
    message: string,
    frames: StackFrame[],
    method: string,
    route: string,
): string {
    const appFrames = frames.filter((frame) => frame.app);
    const chosen = (appFrames.length > 0 ? appFrames : frames).slice(0, 5);
    const parts = [type];

    if (chosen.length === 0) {
        parts.push(normalizeMessage(message));
    } else {
        for (const frame of chosen) parts.push(frameKey(frame));
    }

    const [top] = chosen;
    if (top?.app && nameAround(top, chosen) === undefined) parts.push(`${method} ${route}`);

    return createHash("sha256").update(parts.join("\n")).digest("hex");
}

export function culpritOf(frames: StackFrame[], method: string, route: string): string {
    const frame = frames.find((item) => item.app) ?? frames[0];

    if (frame === undefined) return `${method} ${route}`;

    const name = frame.app ? (nameAround(frame, frames) ?? `${method} ${route}`) : frame.function;

    return `${name} (${frame.file})`;
}
