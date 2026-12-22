
import { env } from "../../config/env.js";
import logger from "../../config/logger.js";
import { prisma } from "../../config/database.js";

import { schedulerService } from "./scheduler.service.js";

let isShuttingDown = false;
let wakeSleep: (() => void) | undefined;

let schedulerLoopPromise: Promise<void>;
let shutdownPromise: Promise<void> | undefined;

function sleep(milliseconds: number): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            wakeSleep = undefined;
            resolve();
        }, milliseconds);

        wakeSleep = () => {
            clearTimeout(timer);
            wakeSleep = undefined;
            resolve();
        };
    });
}

async function runSchedulerLoop(): Promise<void> {
    logger.info("Scheduler process started");

    while (!isShuttingDown) {
        try {
            const result = await schedulerService.runScheduler(
                env.SCHEDULER_BATCH_SIZE,
            );

            logger.info(
                {
                    recoveredCount: result.recoveredJobs.processedCount,
                    recoveredRetriedCount: result.recoveredJobs.retriedCount,
                    recoveredDeadLetteredCount:
                        result.recoveredJobs.deadLetteredCount,
                    recoveredCancelledCount:
                        result.recoveredJobs.cancelledCount,

                    scheduledCount: result.scheduledJobs.processedCount,
                    scheduledCancelledCount:
                        result.scheduledJobs.cancelledCount,

                    retriedCount: result.retriedJobs.processedCount,
                    retriedCancelledCount:
                        result.retriedJobs.cancelledCount,

                    totalProcessed: result.totalProcessed,
                },
                "Scheduler cycle completed",
            );
        } catch (error) {
            logger.error(
                { error },
                "Scheduler cycle failed",
            );
        }

        if (!isShuttingDown) {
            await sleep(env.SCHEDULER_POLL_INTERVAL_MS);
        }
    }

    logger.info("Scheduler loop stopped");
}

function shutdown(signal: string): Promise<void> {
    if (shutdownPromise) {
        return shutdownPromise;
    }

    isShuttingDown = true;
    wakeSleep?.();

    shutdownPromise = (async () => {
        logger.info({ signal }, "Scheduler shutdown requested");

        const forceExitTimer = setTimeout(() => {
            logger.error(
                "Scheduler shutdown timed out; forcing process exit",
            );
            process.exit(1);
        }, env.SCHEDULER_SHUTDOWN_TIMEOUT_MS);

        try {
            // Wait for the current scheduling cycle to finish.
            await schedulerLoopPromise;

            // Disconnect only after the loop has stopped.
            await prisma.$disconnect();

            logger.info("Scheduler shutdown completed");
            process.exitCode = 0;
        } catch (error) {
            logger.error(
                { error },
                "Scheduler shutdown failed",
            );

            process.exitCode = 1;
        } finally {
            clearTimeout(forceExitTimer);
        }
    })();

    return shutdownPromise;
}

process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
});

process.on("SIGINT", () => {
    void shutdown("SIGINT");
});

schedulerLoopPromise = runSchedulerLoop();
