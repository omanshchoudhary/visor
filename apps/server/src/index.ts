import { app } from "./app.ts";
import { config } from "./config.ts";
import { logger } from "./logger.ts";
import { createScheduler } from "./services/scheduler.ts";

const PORT = config.PORT;

const scheduler = createScheduler({
    intervalMs: config.ROLLUP_INTERVAL_MS,
    lagMinutes: config.ROLLUP_LAG_MINUTES,
});

const server = app.listen(PORT, (error) => {
    if (error) {
        throw error;
    }
    logger.info(`Server is running on port ${PORT}`);
    scheduler.start();
});

function shutdown(signal: string): void {
    logger.info(`${signal} received, shutting down`);
    scheduler.stop();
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
