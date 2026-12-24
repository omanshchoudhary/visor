import { describe, expect, it } from "vitest";

import { alertText, toEmail, toSlack, type AlertFacts } from "./alert-text.ts";

const project = { id: "p1", name: "checkout-api", organizationId: "o1" };
const base = "http://localhost:5173/orgs/o1/projects/p1";
const startedAt = new Date("2026-12-24T12:00:00.000Z");

const rate: AlertFacts = {
    kind: "ERROR_RATE",
    startedAt,
    endedAt: null,
    value: 0.0821,
    threshold: 0.05,
    windowMinutes: 5,
    issueCount: null,
    issues: [],
};

const issue = (id: string) => ({
    id,
    type: "TypeError",
    message: `boom ${id}`,
    culprit: "pay (src/pay.js)",
});

const issues = (kind: "NEW_ISSUE" | "REGRESSION", shown: number, count = shown): AlertFacts => ({
    ...rate,
    kind,
    value: null,
    threshold: null,
    windowMinutes: null,
    issueCount: count,
    issues: Array.from({ length: shown }, (_, index) => issue(`i${index + 1}`)),
});

describe("alertText", () => {
    it("says what is wrong and what the limit is", () => {
        expect(alertText(rate, "START", project)).toEqual({
            title: "High error rate in checkout-api",
            lines: ["8.21% of requests failed in the last 5 minutes. Your limit is 5%."],
            url: `${base}?range=1h`,
        });
        expect(
            alertText({ ...rate, kind: "SLOW", value: 1432, threshold: 800 }, "START", project)
                .lines,
        ).toEqual([
            "The slowest 5% of requests took 1.43 s or longer in the last 5 minutes. Your limit is 800 ms.",
        ]);
    });

    it("drops the number for a window of one minute", () => {
        expect(alertText({ ...rate, windowMinutes: 1 }, "START", project).lines[0]).toContain(
            "failed in the last minute.",
        );
    });

    it.each([
        [20_000, "1 minute"],
        [14 * 60_000, "14 minutes"],
        [120 * 60_000, "2 h"],
        [125 * 60_000, "2 h 5 min"],
    ])("says how long it lasted, %i ms", (ms, text) => {
        const endedAt = new Date(startedAt.getTime() + ms);

        expect(alertText({ ...rate, endedAt }, "END", project)).toMatchObject({
            title: "Error rate is back to normal in checkout-api",
            lines: [`The problem lasted ${text}.`],
        });
    });

    it("links one bug to its own page and several to the list", () => {
        expect(alertText(issues("NEW_ISSUE", 1), "START", project)).toEqual({
            title: "New bug in checkout-api",
            lines: ["TypeError: boom i1 in pay (src/pay.js)"],
            url: `${base}/issues/i1`,
        });
        const many = alertText(issues("REGRESSION", 5, 9), "START", project);
        expect(many.title).toBe("9 fixed bugs came back in checkout-api");
        expect(many.lines).toHaveLength(6);
        expect(many.lines.at(-1)).toBe("and 4 more");
        expect(many.url).toBe(`${base}/issues`);
    });
});

describe("toSlack", () => {
    it("never lets an error message or a project name ping people", () => {
        const text = toSlack(
            alertText(
                {
                    ...issues("NEW_ISSUE", 1),
                    issues: [{ ...issue("i1"), message: "<!channel> <https://evil.com|click>" }],
                },
                "START",
                { ...project, name: "<!here>" },
            ),
        );

        expect(text).not.toMatch(/<!|<https:\/\/evil/);
        expect(text).toContain(`<${base}/issues/i1|Open in Visor>`);
    });
});

describe("toEmail", () => {
    it("uses the title as the subject and carries the link", () => {
        const mail = toEmail(alertText(rate, "START", project));

        expect(mail.subject).toBe("High error rate in checkout-api");
        expect(mail.text).toContain(`${base}?range=1h`);
    });
});
