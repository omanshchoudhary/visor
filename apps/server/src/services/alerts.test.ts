import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app.ts";
import { prisma } from "../db.ts";
import type { AlertKind } from "../generated/prisma/client.ts";
import {
    createApiKey,
    createOrganization,
    createProject,
    signUp,
    type Account,
} from "../test/api.ts";
import { resetDatabase } from "../test/database.ts";
import { deliverAlerts } from "./alert-delivery.ts";
import { checkAlerts } from "./alerts.ts";
import { sendMail } from "./mailer.ts";
import { bandFor, floorToMinute, BAND_COUNT } from "./rollup.ts";
import { encrypt } from "./secrets.ts";

vi.mock("./mailer.ts", () => ({ sendMail: vi.fn() }));

const MINUTE_MS = 60_000;
const start = floorToMinute(new Date()).getTime();
const url = "https://hooks.slack.com/services/T000/B000/abcDEF123";

let owner: Account;
let organizationId: string;
let projectId: string;
let posts: string[];
let slackStatus: number;

const at = (minutes: number) => new Date(start + minutes * MINUTE_MS);

async function traffic(
    minutes: number,
    requests: number,
    failed: number,
    durationUs = 10_000,
    project = projectId,
): Promise<void> {
    const latency = new Array<number>(BAND_COUNT).fill(0);
    latency[bandFor(durationUs)] = requests;

    await prisma.routeMinute.create({
        data: {
            projectId: project,
            route: "/pay",
            method: "POST",
            minute: at(minutes),
            requests,
            clientErrors: 0,
            serverErrors: failed,
            durationSumUs: BigInt(requests * durationUs),
            durationMaxUs: durationUs,
            latency,
        },
    });
}

async function run(minutes: number): Promise<void> {
    await checkAlerts(at(minutes));
    await deliverAlerts(at(minutes));
}

// opens every database connection first, so the calls really overlap
async function together(run: () => Promise<unknown>): Promise<void> {
    await Promise.all(
        Array.from({ length: 10 }, () => prisma.$queryRaw`SELECT 1 FROM pg_sleep(0.05)`),
    );
    await Promise.all(Array.from({ length: 6 }, run));
}

const titles = () => posts.map((text) => text.split("\n")[0]?.replaceAll("*", ""));

async function connect(project = projectId): Promise<void> {
    await prisma.slackConnection.create({
        data: { projectId: project, encryptedUrl: encrypt(url), ending: "F123" },
    });
}

beforeEach(async () => {
    await resetDatabase();
    vi.mocked(sendMail).mockReset().mockResolvedValue(undefined);
    owner = await signUp("owner@example.com");
    organizationId = await createOrganization(owner, "Acme");
    projectId = await createProject(owner, organizationId, "api");
    await connect();
    posts = [];
    slackStatus = 200;
    vi.stubGlobal(
        "fetch",
        vi.fn((target: string, init: RequestInit) => {
            expect(target).toBe(url);
            if (slackStatus === 200) {
                posts.push((JSON.parse(init.body as string) as { text: string }).text);
            }

            return Promise.resolve(new Response("ok", { status: slackStatus }));
        }),
    );
});

describe("error rate and response time alerts", () => {
    it("sends one message when it starts and one when it's over, nothing in between", async () => {
        await traffic(-1, 100, 0);
        await run(0);
        expect(posts).toEqual([]);

        for (let minute = 0; minute < 4; minute += 1) {
            await traffic(minute, 100, 30);
            await run(minute + 1);
        }
        expect(titles()).toEqual(["High error rate in api"]);

        for (let minute = 4; minute < 12; minute += 1) {
            await traffic(minute, 100, 0);
            await run(minute + 1);
        }
        expect(titles()).toEqual(["High error rate in api", "Error rate is back to normal in api"]);

        const [alert] = await prisma.alert.findMany();
        expect(alert).toMatchObject({ kind: "ERROR_RATE", threshold: 0.05, windowMinutes: 5 });
        expect(alert?.startedAt).toEqual(at(1));
        expect(alert?.endedAt).toEqual(at(9));
    });

    it("alerts on slow responses and leaves a fast project alone", async () => {
        await traffic(0, 100, 0, 1_800_000);
        await run(1);

        expect(titles()).toEqual(["Slow responses in api"]);
        expect(await prisma.alert.count()).toBe(1);
    });

    it("stays silent on fewer than 20 requests", async () => {
        await traffic(0, 19, 19);
        await run(1);
        expect(posts).toEqual([]);

        await traffic(1, 1, 1);
        await run(2);
        expect(titles()).toEqual(["High error rate in api"]);
    });

    it("doesn't call it over because the traffic stopped", async () => {
        await traffic(0, 100, 50);
        await run(1);
        await run(30);
        expect(posts).toHaveLength(1);

        await traffic(30, 3, 0);
        await run(31);
        expect(titles()).toEqual(["High error rate in api", "Error rate is back to normal in api"]);
    });

    it("stays quiet for 30 minutes after a problem ends, then alerts again", async () => {
        await prisma.alertRule.updateMany({ data: { windowMinutes: 1 } });

        for (let minute = 0; minute < 30; minute += 1) {
            await traffic(minute, 100, minute % 2 === 0 ? 6 : 4);
            await run(minute + 1);
        }
        expect(posts).toHaveLength(2);

        await traffic(40, 100, 6);
        await run(41);
        expect(posts).toHaveLength(3);
    });

    it("uses the project's own numbers and skips a rule that is off", async () => {
        await prisma.alertRule.update({
            where: { projectId_kind: { projectId, kind: "ERROR_RATE" } },
            data: { threshold: 0.5 },
        });
        await traffic(0, 100, 40);
        await run(1);
        expect(posts).toEqual([]);

        await prisma.alertRule.updateMany({ data: { enabled: false } });
        await traffic(1, 100, 100);
        await run(2);
        expect(posts).toEqual([]);
        expect(await prisma.alert.count()).toBe(0);
    });

    it("keeps projects apart", async () => {
        const other = await createProject(owner, organizationId, "other");
        await connect(other);
        await traffic(0, 100, 50, 10_000, other);
        await traffic(0, 100, 0);
        await run(1);

        expect(titles()).toEqual(["High error rate in other"]);
    });

    it("sends one message when several servers check at the same moment", async () => {
        await traffic(0, 100, 50);
        await together(() => checkAlerts(at(1)));
        await together(() => deliverAlerts(at(1)));
        expect(posts).toHaveLength(1);

        await traffic(8, 100, 0);
        await together(() => checkAlerts(at(9)));
        await together(() => deliverAlerts(at(9)));
        expect(posts).toHaveLength(2);
        expect(await prisma.alert.count()).toBe(1);
    });
});

describe("bug alerts", () => {
    let key: string;

    beforeEach(async () => {
        key = (await createApiKey(owner, organizationId, projectId)).key;
    });

    async function fail(...types: string[]): Promise<void> {
        const response = await request(app)
            .post("/api/ingest")
            .set("Authorization", `Bearer ${key}`)
            .send({
                version: 1,
                events: [],
                errors: types.map((type) => ({
                    id: randomUUID(),
                    route: "/pay",
                    method: "POST",
                    startedAt: Date.now(),
                    type,
                    message: "boom",
                    stack: `${type}: boom\n    at pay (src/pay.js:1:1)`,
                })),
            });
        expect(response.status).toBe(202);
    }

    const resolveAll = () =>
        prisma.issue.updateMany({
            data: { status: "RESOLVED", resolvedAt: new Date(Date.now() - 1000) },
        });
    const kinds = async () =>
        (await prisma.alert.findMany({ orderBy: { startedAt: "asc" } })).map((alert) => alert.kind);

    it("tells about a new bug once, however often it happens", async () => {
        await fail("AError", "AError");
        await run(0);
        await fail("AError");
        await run(1);
        await run(20);

        expect(titles()).toEqual(["New bug in api"]);
        expect(posts[0]).toContain("AError: boom in pay (src/pay.js)");
    });

    it("puts many new bugs in one message, and holds the next ones for 10 minutes", async () => {
        await fail(...Array.from({ length: 7 }, (_, index) => `E${index}`));
        await run(0);
        expect(titles()).toEqual(["7 new bugs in api"]);
        expect(posts[0]).toContain("and 2 more");

        await fail("Late1");
        await run(1);
        await fail("Late2");
        await run(9);
        expect(posts).toHaveLength(1);

        await run(10);
        expect(titles()).toEqual(["7 new bugs in api", "2 new bugs in api"]);
    });

    it("tells when a fixed bug comes back", async () => {
        await fail("AError");
        await run(0);
        await resolveAll();
        await fail("AError");
        await run(1);

        expect(titles()).toEqual(["New bug in api", "A fixed bug came back in api"]);
        expect(await kinds()).toEqual(["NEW_ISSUE", "REGRESSION"] satisfies AlertKind[]);
    });

    it("forgets bugs that came in while the rule was off", async () => {
        await prisma.alertRule.updateMany({ data: { enabled: false } });
        await fail("AError");
        await run(0);
        await prisma.alertRule.updateMany({ data: { enabled: true } });
        await run(1);

        expect(posts).toEqual([]);
    });

    it("sends one message when several servers check at the same moment", async () => {
        await fail("AError", "BError");
        await together(() => checkAlerts(at(0)));
        await together(() => deliverAlerts(at(0)));

        expect(titles()).toEqual(["2 new bugs in api"]);
    });
});

describe("delivery", () => {
    it("tries again while slack is down, in order, and shows why until it works", async () => {
        slackStatus = 500;
        await traffic(0, 100, 50);
        await run(1);
        await traffic(8, 100, 0);
        await run(9);
        expect(posts).toEqual([]);
        expect((await prisma.slackConnection.findFirstOrThrow()).error).toMatch(/500/);

        slackStatus = 200;
        await run(12);
        await run(13);
        expect(titles()).toEqual(["High error rate in api", "Error rate is back to normal in api"]);
        expect((await prisma.slackConnection.findFirstOrThrow()).error).toBeNull();
    });

    it("stops trying a link slack has turned off", async () => {
        slackStatus = 404;
        await traffic(0, 100, 50);
        await run(1);
        await run(20);

        expect(fetch).toHaveBeenCalledTimes(1);
        expect(await prisma.alertMessage.count({ where: { status: "FAILED" } })).toBe(1);
        expect((await prisma.slackConnection.findFirstOrThrow()).error).toMatch(/no longer/);
    });

    it("gives up after 6 tries", async () => {
        slackStatus = 500;
        await traffic(0, 100, 50);
        for (let minute = 1; minute < 120; minute += 1) await deliverAfterCheck(minute);

        expect(fetch).toHaveBeenCalledTimes(6);
        expect(await prisma.alertMessage.count({ where: { status: "FAILED" } })).toBe(1);
    });

    async function deliverAfterCheck(minute: number): Promise<void> {
        if (minute === 1) await checkAlerts(at(minute));
        await deliverAlerts(at(minute));
    }

    it("emails only members who asked for it", async () => {
        const leaver = await signUp("leaver@example.com");
        await prisma.slackConnection.deleteMany();
        await prisma.alertEmail.createMany({
            data: [
                { projectId, userId: owner.userId },
                { projectId, userId: leaver.userId },
            ],
        });
        await traffic(0, 100, 50);
        await run(1);

        expect(vi.mocked(sendMail).mock.calls.map(([mail]) => mail.to)).toEqual([
            "owner@example.com",
        ]);
        expect(posts).toEqual([]);
    });

    it("keeps the history even with nowhere to send it", async () => {
        await prisma.slackConnection.deleteMany();
        await traffic(0, 100, 50);
        await run(1);

        expect(posts).toEqual([]);
        expect(await prisma.alert.count()).toBe(1);
    });
});
