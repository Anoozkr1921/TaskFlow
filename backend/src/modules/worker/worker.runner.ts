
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

const worker = new Worker(
    env.WORKER_QUEUE_NAME,
    async (bullJob) => {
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

        const controller = new AbortController();

        const result = await executeStartedJob(
            prepared.job,
            controller.signal,
        );

        if (result.status === "LEASE_LOST") {
            logger.warn(
                {
                    jobId: prepared.job.jobId,
                    workerId,
                    executionGeneration:
                        prepared.job.executionGeneration,
                },
                "Worker lost execution lease",
            );
        }

        return result;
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

let shutdownPromise: Promise<void> | null = null;

async function shutdown(signal: string): Promise<void> {
    if (shutdownPromise !== null) {
        return shutdownPromise;
    }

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
            // Stop fetching new jobs and wait for active jobs.
            await worker.close();

            logger.info(
                { workerId },
                "BullMQ worker closed successfully",
            );

            // Close Redis only after the worker has stopped.
            await queueRedis.quit();

            logger.info(
                { workerId },
                "Worker Redis connection closed",
            );

            // Disconnect PostgreSQL after job execution has stopped.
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

    void shutdown("uncaughtException");
});

process.on("unhandledRejection", (reason) => {
    logger.fatal(
        { reason },
        "Unhandled promise rejection in worker process",
    );

    void shutdown("unhandledRejection");
});

export { worker, workerId, shutdown };
