import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { logger } from "../logger.ts";
import { rollupDay, rollupHour, rollupMinute } from "./rollup.ts";
import {
    createDayScheduler,
    createHourScheduler,
    createScheduler,
    daysToRoll,
    hoursToRoll,
    minutesToRoll,
} from "./scheduler.ts";

vi.mock("./rollup.ts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./rollup.ts")>()),
    rollupMinute: vi.fn(),
    rollupHour: vi.fn(),
    rollupDay: vi.fn(),
}));

vi.mock("../logger.ts", () => ({ logger: { error: vi.fn() } }));

vi.mock("../db.ts", () => ({
    prisma: { lateMinute: { findMany: vi.fn(() => Promise.resolve([])) } },
}));

const rolled = vi.mocked(rollupMinute);
const rolledHour = vi.mocked(rollupHour);
const rolledDay = vi.mocked(rollupDay);
const logged = vi.mocked(logger.error);

const options = { intervalMs: 60_000, lagMinutes: 3 };

function at(time: string): Date {
    return new Date(`2026-11-02T${time}Z`);
}

describe("minutesToRoll", () => {
    it("answers with the closed minutes behind now, oldest first", () => {
        expect(minutesToRoll(at("14:23:05.000"), 3)).toEqual([
            at("14:20:00.000"),
            at("14:21:00.000"),
            at("14:22:00.000"),
        ]);
    });

    it("leaves the open minute alone", () => {
        expect(minutesToRoll(at("14:23:59.999"), 1)).toEqual([at("14:22:00.000")]);
    });

    it("ignores the seconds on the clock", () => {
        expect(minutesToRoll(at("14:23:00.000"), 1)).toEqual(minutesToRoll(at("14:23:59.999"), 1));
    });

    it("answers with nothing when the window is empty", () => {
        expect(minutesToRoll(at("14:23:05.000"), 0)).toEqual([]);
    });
});

describe("hoursToRoll", () => {
    it("answers with the closed hours behind now, oldest first", () => {
        expect(hoursToRoll(at("14:23:05.000"), 2)).toEqual([
            at("12:00:00.000"),
            at("13:00:00.000"),
        ]);
    });

    it("leaves the open hour alone", () => {
        expect(hoursToRoll(at("14:59:59.999"), 1)).toEqual([at("13:00:00.000")]);
    });

    it("ignores the minutes on the clock", () => {
        expect(hoursToRoll(at("14:00:00.000"), 1)).toEqual(hoursToRoll(at("14:59:59.999"), 1));
    });

    it("answers with nothing when the window is empty", () => {
        expect(hoursToRoll(at("14:23:05.000"), 0)).toEqual([]);
    });

    it("walks back across a day boundary", () => {
        expect(hoursToRoll(at("00:30:00.000"), 2)).toEqual([
            new Date("2026-11-01T22:00:00.000Z"),
            new Date("2026-11-01T23:00:00.000Z"),
        ]);
    });
});

describe("daysToRoll", () => {
    it("answers with the closed days behind now, oldest first", () => {
        expect(daysToRoll(at("14:23:05.000"), 2)).toEqual([
            new Date("2026-10-31T00:00:00.000Z"),
            new Date("2026-11-01T00:00:00.000Z"),
        ]);
    });

    it("leaves the open day alone", () => {
        expect(daysToRoll(at("23:59:59.999"), 1)).toEqual([new Date("2026-11-01T00:00:00.000Z")]);
    });

    it("ignores the time on the clock", () => {
        expect(daysToRoll(at("00:00:00.000"), 1)).toEqual(daysToRoll(at("23:59:59.999"), 1));
    });

    it("answers with nothing when the window is empty", () => {
        expect(daysToRoll(at("14:23:05.000"), 0)).toEqual([]);
    });
});

describe("createScheduler", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        rolled.mockReset();
        rolled.mockResolvedValue(0);
        logged.mockClear();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("rolls every minute in the window and sums the rows", async () => {
        rolled.mockResolvedValueOnce(2).mockResolvedValueOnce(3).mockResolvedValueOnce(4);

        const scheduler = createScheduler(options);

        await expect(scheduler.tick(at("14:23:05.000"))).resolves.toBe(9);
        expect(rolled).toHaveBeenCalledTimes(3);
        expect(rolled.mock.calls.map(([minute]) => minute)).toEqual([
            at("14:20:00.000"),
            at("14:21:00.000"),
            at("14:22:00.000"),
        ]);
    });

    it("joins a tick that is already running instead of overlapping it", async () => {
        const scheduler = createScheduler({ ...options, lagMinutes: 1 });

        const first = scheduler.tick(at("14:23:05.000"));
        const second = scheduler.tick(at("14:23:05.000"));

        expect(second).toBe(first);
        await first;
        expect(rolled).toHaveBeenCalledTimes(1);
    });

    it("runs again once the earlier tick has finished", async () => {
        const scheduler = createScheduler({ ...options, lagMinutes: 1 });

        await scheduler.tick(at("14:23:05.000"));
        await scheduler.tick(at("14:24:05.000"));

        expect(rolled).toHaveBeenCalledTimes(2);
    });

    it("ticks on the interval once started", async () => {
        const scheduler = createScheduler({ ...options, lagMinutes: 1 });

        scheduler.start();

        await vi.advanceTimersByTimeAsync(180_000);
        scheduler.stop();

        expect(rolled).toHaveBeenCalledTimes(3);
    });

    it("does not tick before the first interval elapses", () => {
        const scheduler = createScheduler(options);

        scheduler.start();
        scheduler.stop();

        expect(rolled).not.toHaveBeenCalled();
    });

    it("keeps one timer when it is started twice", async () => {
        const scheduler = createScheduler({ ...options, lagMinutes: 1 });

        scheduler.start();
        scheduler.start();

        await vi.advanceTimersByTimeAsync(60_000);
        scheduler.stop();

        expect(rolled).toHaveBeenCalledTimes(1);
    });

    it("stops ticking once stopped", async () => {
        const scheduler = createScheduler({ ...options, lagMinutes: 1 });

        scheduler.start();
        await vi.advanceTimersByTimeAsync(60_000);
        scheduler.stop();
        await vi.advanceTimersByTimeAsync(300_000);

        expect(rolled).toHaveBeenCalledTimes(1);
    });

    it("survives a rollup that throws and keeps ticking", async () => {
        rolled.mockRejectedValueOnce(new Error("database is down"));

        const scheduler = createScheduler({ ...options, lagMinutes: 1 });

        scheduler.start();
        await vi.advanceTimersByTimeAsync(120_000);
        scheduler.stop();

        expect(rolled).toHaveBeenCalledTimes(2);
        expect(logged).toHaveBeenCalledTimes(1);
        // pino only prints an error under this name
        expect(logged.mock.calls[0]).toEqual([
            { err: new Error("database is down") },
            "rollup tick failed",
        ]);
    });

    it("hands a failure to the caller that asked for the tick", async () => {
        rolled.mockRejectedValueOnce(new Error("database is down"));

        const scheduler = createScheduler({ ...options, lagMinutes: 1 });

        await expect(scheduler.tick(at("14:23:05.000"))).rejects.toThrow("database is down");
        await expect(scheduler.tick(at("14:23:05.000"))).resolves.toBe(0);
    });

    it("stops cleanly when it was never started", () => {
        expect(() => {
            createScheduler(options).stop();
        }).not.toThrow();
    });
});

describe("createHourScheduler", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        rolledHour.mockReset();
        rolledHour.mockResolvedValue(0);
        rolled.mockReset();
        rolled.mockResolvedValue(0);
        logged.mockClear();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("rolls every closed hour in the window and sums the rows", async () => {
        rolledHour.mockResolvedValueOnce(5).mockResolvedValueOnce(7);

        const scheduler = createHourScheduler({ intervalMs: 300_000, lagHours: 2 });

        await expect(scheduler.tick(at("14:23:05.000"))).resolves.toBe(12);
        expect(rolledHour.mock.calls.map(([hour]) => hour)).toEqual([
            at("12:00:00.000"),
            at("13:00:00.000"),
        ]);
    });

    it("rolls hours and never minutes", async () => {
        const scheduler = createHourScheduler({ intervalMs: 300_000, lagHours: 1 });

        await scheduler.tick(at("14:23:05.000"));

        expect(rolledHour).toHaveBeenCalledTimes(1);
        expect(rolled).not.toHaveBeenCalled();
    });

    it("ticks on its own interval once started", async () => {
        const scheduler = createHourScheduler({ intervalMs: 300_000, lagHours: 1 });

        scheduler.start();
        await vi.advanceTimersByTimeAsync(900_000);
        scheduler.stop();

        expect(rolledHour).toHaveBeenCalledTimes(3);
    });

    it("joins a tick that is already running instead of overlapping it", async () => {
        const scheduler = createHourScheduler({ intervalMs: 300_000, lagHours: 1 });

        const first = scheduler.tick(at("14:23:05.000"));
        const second = scheduler.tick(at("14:23:05.000"));

        expect(second).toBe(first);
        await first;
        expect(rolledHour).toHaveBeenCalledTimes(1);
    });

    it("survives a rollup that throws and keeps ticking", async () => {
        rolledHour.mockRejectedValueOnce(new Error("database is down"));

        const scheduler = createHourScheduler({ intervalMs: 300_000, lagHours: 1 });

        scheduler.start();
        await vi.advanceTimersByTimeAsync(600_000);
        scheduler.stop();

        expect(rolledHour).toHaveBeenCalledTimes(2);
        expect(logged).toHaveBeenCalledTimes(1);
        expect(logged.mock.calls[0]?.[1]).toBe("rollup tick failed");
    });
});

describe("createDayScheduler", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        rolledDay.mockReset();
        rolledDay.mockResolvedValue(0);
        rolledHour.mockReset();
        rolledHour.mockResolvedValue(0);
        logged.mockClear();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("rolls every closed day in the window and sums the rows", async () => {
        rolledDay.mockResolvedValueOnce(4).mockResolvedValueOnce(6);

        const scheduler = createDayScheduler({ intervalMs: 3_600_000, lagDays: 2 });

        await expect(scheduler.tick(at("14:23:05.000"))).resolves.toBe(10);
        expect(rolledDay.mock.calls.map(([day]) => day)).toEqual([
            new Date("2026-10-31T00:00:00.000Z"),
            new Date("2026-11-01T00:00:00.000Z"),
        ]);
    });

    it("rolls days and never hours", async () => {
        const scheduler = createDayScheduler({ intervalMs: 3_600_000, lagDays: 1 });

        await scheduler.tick(at("14:23:05.000"));

        expect(rolledDay).toHaveBeenCalledTimes(1);
        expect(rolledHour).not.toHaveBeenCalled();
    });

    it("ticks on its own interval once started", async () => {
        const scheduler = createDayScheduler({ intervalMs: 3_600_000, lagDays: 1 });

        scheduler.start();
        await vi.advanceTimersByTimeAsync(7_200_000);
        scheduler.stop();

        expect(rolledDay).toHaveBeenCalledTimes(2);
    });

    it("stops cleanly when it was never started", () => {
        expect(() => {
            createDayScheduler({ intervalMs: 3_600_000, lagDays: 1 }).stop();
        }).not.toThrow();
    });
});
