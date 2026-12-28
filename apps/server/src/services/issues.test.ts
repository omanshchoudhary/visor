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
            line: "    at JSON.parse (<anonymous>)",
            frame: frame({
                function: "JSON.parse",
                file: "<anonymous>",
                line: null,
                column: null,
                app: false,
            }),
        },
        {
            line: "    at async Promise.all (index 3)",
            frame: frame({
                function: "Promise.all",
                file: "<anonymous>",
                line: null,
                column: null,
                app: false,
            }),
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

function fingerprint(
    type: string,
    message: string,
    frames: StackFrame[],
    method = "GET",
    route = "/checkout",
): string {
    return fingerprintOf(type, message, frames, method, route);
}

describe("fingerprintOf", () => {
    it("ignores line and column numbers", () => {
        const left = [frame({ line: 10, column: 4 }), frame({ line: 1, column: 1, app: false })];
        const right = [frame({ line: 80, column: 12 }), frame({ line: 9, column: 3, app: false })];

        expect(fingerprint("TypeError", "nope", left)).toBe(
            fingerprint("TypeError", "nope", right),
        );
    });

    it("is the same whichever item of a Promise.all failed", () => {
        const printOf = (index: number) =>
            fingerprintOf(
                "Error",
                "no",
                parseStack(
                    `Error: no\n    at charge (src/checkout.ts:10:4)\n    at async Promise.all (index ${index})\n    at async pay (src/checkout.ts:20:4)`,
                ),
                "POST",
                "/checkout",
            );

        expect(printOf(1)).toBe(printOf(0));
    });

    it("changes when the type or the top app frame changes", () => {
        const base = fingerprint("TypeError", "nope", [frame()]);

        expect(fingerprint("Error", "nope", [frame()])).not.toBe(base);
        expect(fingerprint("TypeError", "nope", [frame({ function: "refund" })])).not.toBe(base);
        expect(fingerprint("TypeError", "nope", [frame({ file: "src/refund.ts" })])).not.toBe(base);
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
        const base = fingerprint("TypeError", "nope", appFrames);

        expect(fingerprint("TypeError", "nope", [...appFrames, library])).toBe(base);
        expect(fingerprint("TypeError", "nope", [...appFrames, other])).toBe(base);
        expect(fingerprint("TypeError", "nope", [frame(), library])).toBe(
            fingerprint("TypeError", "nope", [frame(), other]),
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

        expect(fingerprint("TypeError", "nope", [library])).toBe(
            fingerprint("TypeError", "nope", [moved]),
        );
        expect(fingerprint("TypeError", "nope", [library])).not.toBe(
            fingerprint("TypeError", "nope", [other]),
        );
        expect(fingerprint("TypeError", "nope", topFive)).toBe(
            fingerprint("TypeError", "nope", [...topFive, other]),
        );
    });

    it("normalises a message when the stack has no frames", () => {
        const user = fingerprint("Error", "User 42 not found", []);

        expect(fingerprint("Error", "User 97 not found", [])).toBe(user);
        expect(fingerprint("Error", "missing 550e8400-e29b-41d4-a716-446655440000", [])).toBe(
            fingerprint("Error", "missing 11111111-2222-3333-4444-555555555555", []),
        );
        expect(fingerprint("Error", "ptr 0xabc", [])).toBe(fingerprint("Error", "ptr 0xDEF", []));
    });

    describe("in functions without a name", () => {
        const unnamed = (file = "src/server.ts") => frame({ function: "<anonymous>", file });
        const named = (name: string, file: string) => frame({ function: name, file });
        const on = (route: string, frames: StackFrame[], method = "GET") =>
            fingerprint("TypeError", "nope", frames, method, route);

        it("tells routes in the same file apart", () => {
            const cart = on("/cart/:id/total", [unnamed()]);

            expect(on("/coupons/:code", [unnamed()])).not.toBe(cart);
            expect(on("/cart/:id/total", [unnamed()], "POST")).not.toBe(cart);
            expect(on("/cart/:id/total", [unnamed()])).toBe(cart);
        });

        it("still tells them apart behind a named wrapper from another file", () => {
            const wrapped = [unnamed(), named("asyncHandler", "src/async-handler.ts")];

            expect(on("/a", wrapped)).not.toBe(on("/b", wrapped));
        });

        it("keeps a shared named function as one bug on every route", () => {
            const shared = [named("getTotal", "src/cart.ts"), unnamed()];
            const callback = [unnamed("src/cart.ts"), ...shared];

            expect(on("/a", shared)).toBe(on("/b", shared));
            expect(on("/a", callback)).toBe(on("/b", callback));
        });

        it("keeps a library error as one bug on every route", () => {
            const library = [
                frame({ function: "<anonymous>", file: "node_modules/lib/index.js", app: false }),
            ];

            expect(on("/a", library)).toBe(on("/b", library));
        });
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

    it("says the route or the function around it when the code has no name", () => {
        const unnamed = frame({ function: "<anonymous>" });
        const elsewhere = frame({ function: "asyncHandler", file: "src/async-handler.ts" });
        const library = frame({ function: "<anonymous>", file: "node_modules/x.js", app: false });

        expect(culpritOf([unnamed, elsewhere], "GET", "/coupons/:code")).toBe(
            "GET /coupons/:code (src/checkout.ts)",
        );
        expect(culpritOf([unnamed, frame()], "GET", "/coupons/:code")).toBe(
            "charge (src/checkout.ts)",
        );
        expect(culpritOf([library], "GET", "/a")).toBe("<anonymous> (node_modules/x.js)");
    });
});
