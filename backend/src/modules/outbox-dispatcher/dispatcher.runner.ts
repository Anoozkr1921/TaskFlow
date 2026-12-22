import { hostname } from "node:os";
import { randomUUID } from "node:crypto";

import { env } from "../../config/env.js";
import logger from "../../config/logger.js";
import queueRedis from "../../config/queue.js";
import { prisma } from "../../config/database.js";
import { queueRegistry } from "../../config/queue-registry.js";
import { dispatcherService } from "./dispatcher.service.js";

const shutdownController = new AbortController();
const dispatcherId = `${hostname()}-${process.pid}-${randomUUID()}`;

let isShuttingDown = false;

const sleep = (
    ms: number,
    signal: AbortSignal,
): Promise<void> =>
    new Promise((resolve) => {
        if (signal.aborted) {
            resolve();
            return;
        }

        const finish = (): void => {
            clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            resolve();
        };

        const timer = setTimeout(finish, ms);

        signal.addEventListener("abort", finish, { once: true });
    });

async function runDispatcher(): Promise<void> {
    logger.info(
        { dispatcherId },
        "Outbox dispatcher started",
    );

    while (!isShuttingDown) {
        try {
            const result = await dispatcherService.runDispatcherBatch(
                dispatcherId,
            );

            logger.info(
                { dispatcherId, ...result },
                "Outbox dispatcher batch completed",
            );

            // If the batch was full, immediately check for more work.
            if (result.claimed === env.OUTBOX_BATCH_SIZE) {
                continue;
            }
        } catch (error) {
            logger.error(
                { error, dispatcherId },
                "Outbox dispatcher batch failed",
            );
        }

        await sleep(
            env.OUTBOX_POLL_INTERVAL_MS,
            shutdownController.signal,
        );
    }

    logger.info({ dispatcherId }, "Outbox dispatcher polling stopped");
}

let shutdownPromise: Promise<void> | undefined;
let dispatcherPromise: Promise<void> = Promise.resolve();

async function shutdown(signal: string): Promise<void> {
    if (shutdownPromise) {
        return shutdownPromise;
    }

    isShuttingDown = true;
    shutdownController.abort();

    shutdownPromise = (async () => {
        logger.info(
            { signal, dispatcherId },
            "Dispatcher shutdown initiated",
        );

        // Wait for the active dispatcher loop to finish.
        let shutdownTimer: ReturnType<typeof setTimeout> | undefined;

        try {
            await Promise.race([
                dispatcherPromise,
                new Promise<never>((_, reject) => {
                    shutdownTimer = setTimeout(() => {
                        reject(
                            new Error("Dispatcher shutdown timed out"),
                        );
                    }, env.DISPATCHER_SHUTDOWN_TIMEOUT_MS);
                }),
            ]);
        } catch (error) {
            logger.error(
                { error, dispatcherId },
                "Dispatcher shutdown deadline exceeded; forcing process exit",
            );

            process.exit(1);
        } finally {
            if (shutdownTimer) {
                clearTimeout(shutdownTimer);
            }
        }

        logger.info(
            { dispatcherId },
            "Active dispatcher work completed",
        );

        const queueResults = await Promise.allSettled([
            queueRegistry.closeAll(),
        ]);

        const redisResult = await Promise.allSettled([
            queueRedis.quit(),
        ]);

        const databaseResult = await Promise.allSettled([
            prisma.$disconnect(),
        ]);

        const cleanupResults = [
            ...queueResults,
            ...redisResult,
            ...databaseResult,
        ];

        for (const result of cleanupResults) {
            if (result.status === "rejected") {
                logger.error(
                    { error: result.reason, dispatcherId },
                    "Resource cleanup failed",
                );
                process.exitCode = 1;
            }
        }

        logger.info(
            { dispatcherId },
            "Dispatcher shutdown completed",
        );
    })();

    return shutdownPromise;
}
dispatcherPromise = runDispatcher();

process.on("SIGINT", () => {
    void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
});