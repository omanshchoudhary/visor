import { app } from "./app.ts";
import { config } from "./config.ts";
import { logger } from "./logger.ts";
import { createDayScheduler, createHourScheduler, createScheduler } from "./services/scheduler.ts";

const PORT = config.PORT;

const schedulers = [
    createScheduler({
        intervalMs: config.ROLLUP_INTERVAL_MS,
        lagMinutes: config.ROLLUP_LAG_MINUTES,
    }),
    createHourScheduler({
        intervalMs: config.ROLLUP_HOUR_INTERVAL_MS,
        lagHours: config.ROLLUP_LAG_HOURS,
    }),
    createDayScheduler({
        intervalMs: config.ROLLUP_DAY_INTERVAL_MS,
        lagDays: config.ROLLUP_LAG_DAYS,
    }),
];

const server = app.listen(PORT, (error) => {
    if (error) {
        throw error;
    }
    logger.info(`Server is running on port ${PORT}`);
    for (const scheduler of schedulers) {
        scheduler.start();
    }
});

function shutdown(signal: string): void {
    logger.info(`${signal} received, shutting down`);
    for (const scheduler of schedulers) {
        scheduler.stop();
    }
    server.close(() => {
        process.exit(0);
    });
}

process.on("SIGTERM", () => {
    shutdown("SIGTERM");
});

process.on("SIGINT", () => {
    shutdown("SIGINT");
});
