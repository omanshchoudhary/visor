import { describe, expect, it } from "vitest";

import { culpritOf, fingerprintOf, parseStack } from "./issues.ts";
import type { StackFrame } from "./issues.ts";

function frame(overrides: Partial<StackFrame> = {}): StackFrame {
    return {
        function: "charge",
        file: "src/checkout.ts",
        line: 10,
        column: 4,
        app: true,
        ...overrides,
    };
}

describe("parseStack", () => {
    it.each<{ line: string; frame: StackFrame }>([
        {
            line: "    at charge (src/checkout.ts:10:4)",
            frame: frame(),
        },
        {
            line: "    at src/checkout.ts:10:4",
            frame: frame({ function: "<anonymous>" }),
        },
        {
            line: "    at async charge (src/checkout.ts:10:4)",
            frame: frame(),
        },
        {
            line: "    at new Foo (src/checkout.ts:10:4)",
            frame: frame({ function: "new Foo" }),
        },
        {
            line: "    at Object.<anonymous> (src/checkout.ts:10:4)",
            frame: frame({ function: "Object.<anonymous>" }),
        },
        {
            line: "    at charge [as pay] (src/checkout.ts:10:4)",
            frame: frame(),
        },
        {
            line: "    at charge (native)",
            frame: frame({ file: "native", line: null, column: null, app: false }),
        },
        {
            line: "    at charge (node:internal/process/task_queues)",
            frame: frame({
                file: "node:internal/process/task_queues",
                line: null,
                column: null,
                app: false,
            }),
        },
    ])("parses $line", ({ line, frame: expected }) => {
        expect(parseStack(`TypeError: nope\n${line}`)).toEqual([expected]);
    });

    it("keeps app frames for relative paths only", () => {
        const frames = parseStack(
            [
                "TypeError: nope",
                "    at app (src/checkout.ts:10:4)",
                "    at dot (./src/checkout.ts:10:4)",
                "    at nested (src/node_modules/lib/index.js:2:2)",
                "    at lib (node_modules/lib/index.js:2:2)",
                "    at abs (/home/app/src/checkout.ts:10:4)",
                "    at win (C:\\app\\src\\checkout.ts:10:4)",
                "    at internal (node:internal/process:1:1)",
                "    at url (file://src/checkout.ts:1:1)",
                "    at boot (internal/bootstrap/switches:1:1)",
            ].join("\n"),
        );

        expect(frames.map((item) => [item.function, item.app])).toEqual([
            ["app", true],
            ["dot", true],
            ["nested", false],
            ["lib", false],
            ["abs", false],
            ["win", false],
            ["internal", false],
            ["url", false],
            ["boot", false],
        ]);
        expect(frames[5]).toMatchObject({ file: "C:\\app\\src\\checkout.ts", line: 10, column: 4 });
    });
});

describe("fingerprintOf", () => {
    it("ignores line and column numbers", () => {
        const left = [frame({ line: 10, column: 4 }), frame({ line: 1, column: 1, app: false })];
        const right = [frame({ line: 80, column: 12 }), frame({ line: 9, column: 3, app: false })];

        expect(fingerprintOf("TypeError", "nope", left)).toBe(
            fingerprintOf("TypeError", "nope", right),
        );
    });

    it("changes when the type or the top app frame changes", () => {
        const base = fingerprintOf("TypeError", "nope", [frame()]);

        expect(fingerprintOf("Error", "nope", [frame()])).not.toBe(base);
        expect(fingerprintOf("TypeError", "nope", [frame({ function: "refund" })])).not.toBe(base);
        expect(fingerprintOf("TypeError", "nope", [frame({ file: "src/refund.ts" })])).not.toBe(
            base,
        );
    });

    it("ignores library frames once an app frame is present", () => {
        const appFrames = ["a", "b", "c", "d", "e"].map((name, index) =>
            frame({ function: name, file: `src/${name}.ts`, line: index + 1 }),
        );
        const library = frame({
            function: "wrap",
            file: "node_modules/lib/index.js",
            app: false,
        });
        const other = frame({
            function: "next",
            file: "node_modules/other/index.js",
            app: false,
        });
        const base = fingerprintOf("TypeError", "nope", appFrames);

        expect(fingerprintOf("TypeError", "nope", [...appFrames, library])).toBe(base);
        expect(fingerprintOf("TypeError", "nope", [...appFrames, other])).toBe(base);
        expect(fingerprintOf("TypeError", "nope", [frame(), library])).toBe(
            fingerprintOf("TypeError", "nope", [frame(), other]),
        );
    });

    it("uses library frames when the stack never enters the app", () => {
        const library = frame({
            function: "wrap",
            file: "node_modules/lib/index.js",
            line: 1,
            column: 1,
            app: false,
        });
        const moved = frame({ ...library, line: 40, column: 8 });
        const other = frame({ ...library, function: "next" });
        const topFive = ["a", "b", "c", "d", "e"].map((name) =>
            frame({ function: name, file: "node_modules/lib/index.js", app: false }),
        );

        expect(fingerprintOf("TypeError", "nope", [library])).toBe(
            fingerprintOf("TypeError", "nope", [moved]),
        );
        expect(fingerprintOf("TypeError", "nope", [library])).not.toBe(
            fingerprintOf("TypeError", "nope", [other]),
        );
        expect(fingerprintOf("TypeError", "nope", topFive)).toBe(
            fingerprintOf("TypeError", "nope", [...topFive, other]),
        );
    });

    it("normalises a message when the stack has no frames", () => {
        const user = fingerprintOf("Error", "User 42 not found", []);

        expect(fingerprintOf("Error", "User 97 not found", [])).toBe(user);
        expect(fingerprintOf("Error", "missing 550e8400-e29b-41d4-a716-446655440000", [])).toBe(
            fingerprintOf("Error", "missing 11111111-2222-3333-4444-555555555555", []),
        );
        expect(fingerprintOf("Error", "ptr 0xabc", [])).toBe(
            fingerprintOf("Error", "ptr 0xDEF", []),
        );
    });
});

describe("culpritOf", () => {
    it("picks the top app frame, then any frame, then the route", () => {
        const app = frame();
        const library = frame({
            function: "wrap",
            file: "node_modules/lib/index.js",
            app: false,
        });

        expect(culpritOf([library, app], "GET", "/users/:id")).toBe("charge (src/checkout.ts)");
        expect(culpritOf([library], "POST", "/checkout")).toBe("wrap (node_modules/lib/index.js)");
        expect(culpritOf([], "POST", "/checkout")).toBe("POST /checkout");
    });
});
