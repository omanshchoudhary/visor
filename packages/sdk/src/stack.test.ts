import { describe, expect, it } from "vitest";

import { relativeStack } from "./stack.ts";

const root = "/home/app";

function frames(count: number, path: string): string {
    return [
        "TypeError: boom",
        ...Array.from({ length: count }, (_, index) => `    at fn (${path}:${String(index)}:1)`),
    ].join("\n");
}

describe("relativeStack", () => {
    it("makes absolute paths and file urls under the root relative", () => {
        const stack = [
            "TypeError: boom",
            "    at fn (/home/app/src/a.ts:4:2)",
            "    at fn (file:///home/app/src/a.ts:4:2)",
            "    at fn (/home/app/node_modules/express/index.js:1:1)",
        ].join("\n");

        expect(relativeStack(stack, root)).toBe(
            [
                "TypeError: boom",
                "    at fn (src/a.ts:4:2)",
                "    at fn (src/a.ts:4:2)",
                "    at fn (node_modules/express/index.js:1:1)",
            ].join("\n"),
        );
    });

    it("leaves node internals and paths outside the root untouched", () => {
        const stack = [
            "TypeError: boom",
            "    at foo (node:internal/modules/cjs/loader:1:1)",
            "    at bar (/other/src/a.ts:2:2)",
            "    at baz (/home/app-other/src/a.ts:3:3)",
        ].join("\n");

        expect(relativeStack(stack, root)).toBe(stack);
    });

    it("keeps the header and drops frames after the fiftieth", () => {
        const result = relativeStack(frames(60, "/home/app/src/a.ts"), root);
        const lines = result.split("\n");

        expect(lines[0]).toBe("TypeError: boom");
        expect(lines).toHaveLength(51);
        expect(lines[1]).toBe("    at fn (src/a.ts:0:1)");
        expect(lines[50]).toBe("    at fn (src/a.ts:49:1)");
        expect(result).not.toContain("src/a.ts:50:1");
    });

    it("strips the root only where a path starts", () => {
        const stack = [
            "TypeError: boom",
            "    at /home/app/src/a.ts:1:1",
            "    at f (/srv/home/app/x.js:1:1)",
        ].join("\n");

        expect(relativeStack(stack, root)).toBe(
            ["TypeError: boom", "    at src/a.ts:1:1", "    at f (/srv/home/app/x.js:1:1)"].join(
                "\n",
            ),
        );
    });

    it("keeps a folder named like the root inside the path", () => {
        const stack = ["Error: boom", "    at f (/app/src/app/routes.ts:1:1)"].join("\n");

        expect(relativeStack(stack, "/app")).toBe(
            ["Error: boom", "    at f (src/app/routes.ts:1:1)"].join("\n"),
        );
    });

    it("keeps a multi-line message whole and counts only frames", () => {
        const stack = [
            "Error: first line",
            "second line",
            "third line",
            ...Array.from(
                { length: 60 },
                (_, index) => `    at fn (/home/app/a.ts:${String(index)}:1)`,
            ),
        ].join("\n");
        const lines = relativeStack(stack, root).split("\n");

        expect(lines.slice(0, 3)).toEqual(["Error: first line", "second line", "third line"]);
        expect(lines).toHaveLength(53);
        expect(lines[52]).toBe("    at fn (a.ts:49:1)");
    });

    it("strips a windows root with backslashes", () => {
        const stack = ["TypeError: boom", "    at fn (C:\\proj\\src\\a.ts:4:2)"].join("\n");

        expect(relativeStack(stack, "C:\\proj")).toBe(
            ["TypeError: boom", "    at fn (src\\a.ts:4:2)"].join("\n"),
        );
    });
});
