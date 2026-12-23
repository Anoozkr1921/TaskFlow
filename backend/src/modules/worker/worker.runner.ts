
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { Worker } from "bullmq";

import { env } from "../../config/env.js";
import { prisma } from "../../config/database.js";
import queueRedis from "../../config/queue.js";
import logger from "../../config/logger.js";

import { prepareJobExecution } from "./worker.processor.js";
import { executeStartedJob } from "./worker.service.js";

const workerId = `${hostname()}-${process.pid}-${randomUUID()}`;

const activeControllers = new Set<AbortController>();

let isShuttingDown = false;
let shutdownPromise: Promise<void> | null = null;

const worker = new Worker(
    env.WORKER_QUEUE_NAME,
    async (bullJob) => {
        const controller = new AbortController();

        activeControllers.add(controller);

        // A delivery may already be entering the processor when
        // shutdown starts. Do not allow it to execute normally.
        if (isShuttingDown) {
            controller.abort(
                new Error("Worker is shutting down"),
            );
        }

        try {
            const prepared = await prepareJobExecution(
                bullJob,
                workerId,
            );

            if (prepared.status === "IGNORED") {
                logger.warn(
                    {
                        bullJobId: bullJob.id,
                        reason: prepared.reason,
                    },
                    "BullMQ delivery ignored",
                );

                return { status: "IGNORED" };
            }

            const result = await executeStartedJob(
                prepared.job,
                controller.signal,
            );

            switch (result.status) {
                case "COMPLETED":
                    logger.info(
                        {
                            jobId: result.job.jobId,
                            workerId,
                            status: result.job.status,
                        },
                        "Job execution completed",
                    );
                    break;

                case "FAILED":
                    logger.warn(
                        {
                            jobId: result.job.jobId,
                            workerId,
                            status: result.job.status,
                            attempts: result.job.attempts,
                            maxAttempts: result.job.maxAttempts,
                            nextRunAt: result.job.nextRunAt,
                        },
                        "Job execution failed",
                    );
                    break;

                case "CANCELLED":
                    logger.info(
                        {
                            jobId: result.job.jobId,
                            workerId,
                            status: result.job.status,
                        },
                        "Job execution cancelled",
                    );
                    break;

                case "LEASE_LOST":
                    logger.warn(
                        {
                            jobId: prepared.job.jobId,
                            workerId,
                            executionGeneration:
                                prepared.job.executionGeneration,
                        },
                        "Worker lost execution lease",
                    );
                    break;
            }

            return result;
        } finally {
            activeControllers.delete(controller);
        }
    },
    {
        connection: queueRedis,
        concurrency: env.WORKER_CONCURRENCY,
    },
);

worker.on("ready", () => {
    logger.info(
        {
            workerId,
            queueName: env.WORKER_QUEUE_NAME,
            concurrency: env.WORKER_CONCURRENCY,
        },
        "TaskFlow worker is ready",
    );
});

worker.on("completed", (job) => {
    logger.info(
        { bullJobId: job.id },
        "BullMQ delivery completed",
    );
});

worker.on("failed", (job, error) => {
    logger.error(
        {
            bullJobId: job?.id,
            error,
        },
        "BullMQ delivery failed",
    );
});

worker.on("error", (error) => {
    logger.error(
        { error },
        "TaskFlow worker encountered an error",
    );
});

async function shutdown(signal: string): Promise<void> {
    if (shutdownPromise !== null) {
        return shutdownPromise;
    }

    // Set this synchronously before starting asynchronous cleanup.
    isShuttingDown = true;

    shutdownPromise = (async () => {
        logger.info(
            { signal, workerId },
            "Worker graceful shutdown started",
        );

        const timeout = setTimeout(() => {
            logger.fatal(
                {
                    workerId,
                    timeoutMs: env.WORKER_SHUTDOWN_TIMEOUT_MS,
                },
                "Worker graceful shutdown timed out",
            );

            process.exit(1);
        }, env.WORKER_SHUTDOWN_TIMEOUT_MS);

        try {
            // Ask all active executions to stop cooperatively.
            for (const controller of activeControllers) {
                controller.abort(
                    new Error("Worker is shutting down"),
                );
            }

            // Stop fetching jobs and wait for active processors.
            await worker.close();

            logger.info(
                { workerId },
                "BullMQ worker closed successfully",
            );

            await queueRedis.quit();

            logger.info(
                { workerId },
                "Worker Redis connection closed",
            );

            await prisma.$disconnect();

            logger.info(
                { workerId },
                "Worker PostgreSQL connection closed",
            );

            logger.info(
                { workerId },
                "Worker graceful shutdown completed",
            );
        } catch (error: unknown) {
            logger.fatal(
                { error, workerId },
                "Worker shutdown failed",
            );

            process.exitCode = 1;
        } finally {
            clearTimeout(timeout);
        }
    })();

    return shutdownPromise;
}

process.on("SIGINT", () => {
    void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
});

process.on("uncaughtException", (error) => {
    logger.fatal(
        { error },
        "Uncaught exception in worker process",
    );

    process.exitCode = 1;
    void shutdown("uncaughtException");
});

process.on("unhandledRejection", (reason) => {
    logger.fatal(
        { reason },
        "Unhandled promise rejection in worker process",
    );

    process.exitCode = 1;
    void shutdown("unhandledRejection");
});

export { worker, workerId, shutdown };
