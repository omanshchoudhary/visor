import { app } from "./app.ts";
import { config } from "./config.ts";
import { prisma } from "./db.ts";
import { logger } from "./logger.ts";
import { createDeliveryJob } from "./services/alert-delivery.ts";
import { checkAlerts } from "./services/alerts.ts";
import { createRetentionJob } from "./services/retention.ts";
import {
    catchUp,
    createDayScheduler,
    createHourScheduler,
    createScheduler,
} from "./services/scheduler.ts";

const PORT = config.PORT;
const ALERT_DELIVERY_INTERVAL_MS = 15_000;
const CATCH_UP_MINUTES = 60; // events up to an hour old are still accepted

const schedulers = [
    createScheduler({
        intervalMs: config.ROLLUP_INTERVAL_MS,
        lagMinutes: config.ROLLUP_LAG_MINUTES,
        afterRoll: checkAlerts,
    }),
    createDeliveryJob({ intervalMs: ALERT_DELIVERY_INTERVAL_MS }),
    createHourScheduler({
        intervalMs: config.ROLLUP_HOUR_INTERVAL_MS,
        lagHours: config.ROLLUP_LAG_HOURS,
    }),
    createDayScheduler({
        intervalMs: config.ROLLUP_DAY_INTERVAL_MS,
        lagDays: config.ROLLUP_LAG_DAYS,
    }),
    createRetentionJob({
        intervalMs: config.RETENTION_INTERVAL_MS,
        eventsDays: config.RETENTION_EVENTS_DAYS,
        minutesDays: config.RETENTION_MINUTES_DAYS,
        hoursDays: config.RETENTION_HOURS_DAYS,
        daysDays: config.RETENTION_DAYS_DAYS,
    }),
];

let stopping = false;

const server = app.listen(PORT, (error) => {
    if (error) {
        throw error;
    }
    logger.info(`Server is running on port ${PORT}`);
    catchUp(new Date(), CATCH_UP_MINUTES)
        .catch((error: unknown) => {
            logger.error({ error }, "startup catch-up failed");
        })
        .finally(() => {
            if (stopping) return;
            for (const scheduler of schedulers) {
                scheduler.start();
            }
        });
});

function shutdown(signal: string): void {
    logger.info(`${signal} received, shutting down`);
    stopping = true;
    for (const scheduler of schedulers) {
        scheduler.stop();
    }
    server.close(() => {
        void Promise.all(schedulers.map((scheduler) => scheduler.drain()))
            .then(() => prisma.$disconnect())
            .finally(() => {
                process.exit(0);
            });
    });
}

process.on("SIGTERM", () => {
    shutdown("SIGTERM");
});

process.on("SIGINT", () => {
    shutdown("SIGINT");
});
