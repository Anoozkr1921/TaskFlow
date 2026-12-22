
import { prisma } from "../../config/database.js";
import { env } from "../../config/env.js";
import { calculateRetryDelayMs } from "../jobs/job-retry.util.js";
import { outboxRepository } from "../outbox/outbox.repository.js";
import { OUTBOX_EVENT_TYPES } from "../outbox/outbox.constants.js";
import { buildJobQueueDedupeKey } from "../outbox/outbox.util.js";

import type {
    DueScheduledJob,
    ScheduleDueJobsResult,
    DueRetryJob,
    RecoverExpiredLeasesResult,
} from "./scheduler.types.js";

export const schedulerRepository = {
    async recoverExpiredLeases(
        batchSize: number,
    ): Promise<RecoverExpiredLeasesResult> {
        if (!Number.isInteger(batchSize) || batchSize < 1) {
            throw new Error("Batch size must be a positive integer");
        }

        return prisma.$transaction(
            async (tx) => {
                const expiredJobs = await tx.$queryRaw<
                    Array<{
                        jobId: string;
                        workerId: string | null;
                        executionGeneration: number;
                        attempts: number;
                        maxAttempts: number;
                        cancelRequested: boolean;
                    }>
                >`
                    SELECT
                        id AS "jobId",
                        locked_by AS "workerId",
                        execution_generation AS "executionGeneration",
                        attempts,
                        "maxAttempts",
                        (cancel_requested_at IS NOT NULL) AS "cancelRequested"
                    FROM jobs
                    WHERE
                        status = 'PROCESSING'
                        AND locked_until <= clock_timestamp()
                    ORDER BY locked_until ASC
                    LIMIT ${batchSize}
                    FOR UPDATE SKIP LOCKED;
                `;

                let retriedCount = 0;
                let deadLetteredCount = 0;
                let cancelledCount = 0;

                const jobIds: string[] = [];

                for (const job of expiredJobs) {
                    const shouldRetry =
                        !job.cancelRequested &&
                        job.attempts < job.maxAttempts;

                    const retryDelayMs = shouldRetry
                        ? calculateRetryDelayMs(
                            job.attempts,
                            env.JOB_RETRY_BASE_DELAY_MS,
                            env.JOB_RETRY_MAX_DELAY_MS,
                        )
                        : null;

                    const updatedJobs = await tx.$queryRaw<
                        Array<{
                            jobId: string;
                            status: "RETRYING" | "DEAD_LETTER" | "CANCELLED";
                        }>
                    >`
                        UPDATE jobs
                        SET
                            status = CASE
                                WHEN ${job.cancelRequested}
                                    THEN 'CANCELLED'::"JobStatus"
                                WHEN ${shouldRetry}
                                    THEN 'RETRYING'::"JobStatus"
                                ELSE 'DEAD_LETTER'::"JobStatus"
                            END,
                            last_error = CASE
                                WHEN ${job.cancelRequested}
                                    THEN 'Job cancellation requested before lease recovery'
                                ELSE 'Worker lease expired before execution completed'
                            END,
                            next_run_at = CASE
                                WHEN ${shouldRetry}
                                    THEN clock_timestamp()
                                        + (${retryDelayMs} * INTERVAL '1 millisecond')
                                ELSE NULL
                            END,
                            finished_at = CASE
                                WHEN ${shouldRetry}
                                    THEN NULL
                                ELSE clock_timestamp()
                            END,
                            execution_generation = execution_generation + 1,
                            locked_by = NULL,
                            locked_until = NULL,
                            updated_at = clock_timestamp()
                        WHERE
                            id = ${job.jobId}::uuid
                            AND status = 'PROCESSING'
                            AND execution_generation = ${job.executionGeneration}
                            AND locked_until <= clock_timestamp()
                        RETURNING
                            id AS "jobId",
                            status::text AS status;
                    `;

                    const recoveredJob = updatedJobs[0];

                    if (!recoveredJob) {
                        continue;
                    }

                    await tx.jobLog.create({
                        data: {
                            jobId: recoveredJob.jobId,
                            event: "JOB_EXECUTION_LEASE_EXPIRED",
                            message: job.cancelRequested
                                ? "Expired worker execution cancelled"
                                : "Worker execution lease expired",
                            metadata: {
                                previousWorkerId: job.workerId,
                                previousExecutionGeneration:
                                    job.executionGeneration,
                                attempts: job.attempts,
                                maxAttempts: job.maxAttempts,
                                resultingStatus: recoveredJob.status,
                                cancellationRequested: job.cancelRequested,
                                retryDelayMs,
                            },
                        },
                    });

                    jobIds.push(recoveredJob.jobId);

                    switch (recoveredJob.status) {
                        case "RETRYING":
                            retriedCount++;
                            break;

                        case "DEAD_LETTER":
                            deadLetteredCount++;
                            break;

                        case "CANCELLED":
                            cancelledCount++;
                            break;
                    }
                }

                return {
                    processedCount: jobIds.length,
                    retriedCount,
                    deadLetteredCount,
                    cancelledCount,
                    jobIds,
                };
            },
            {
                maxWait: 10_000,
                timeout: 30_000,
            },
        );
    },

    async scheduleDueJobs(
        batchSize: number,
    ): Promise<ScheduleDueJobsResult> {
        if (!Number.isInteger(batchSize) || batchSize < 1) {
            throw new Error("Batch size must be a positive integer");
        }

        return prisma.$transaction(
            async (tx) => {
                const dueJobs = await tx.$queryRaw<
                    Array<DueScheduledJob & { cancelRequested: boolean }>
                >`
                    SELECT
                        id AS "jobId",
                        type,
                        queue_name AS "queueName",
                        payload,
                        (cancel_requested_at IS NOT NULL) AS "cancelRequested"
                    FROM jobs
                    WHERE
                        status = 'SCHEDULED'
                        AND (
                            cancel_requested_at IS NOT NULL
                            OR scheduled_at <= clock_timestamp()
                        )
                    ORDER BY
                        CASE
                            WHEN cancel_requested_at IS NOT NULL THEN 0
                            ELSE 1
                        END,
                        scheduled_at ASC
                    LIMIT ${batchSize}
                    FOR UPDATE SKIP LOCKED;
                `;

                const jobIds: string[] = [];
                let cancelledCount = 0;

                for (const job of dueJobs) {
                    const updatedJobs = await tx.$queryRaw<
                        Array<{
                            jobId: string;
                            queueGeneration: number;
                            status: "QUEUED" | "CANCELLED";
                        }>
                    >`
                        UPDATE jobs
                        SET
                            status = CASE
                                WHEN ${job.cancelRequested}
                                    THEN 'CANCELLED'::"JobStatus"
                                ELSE 'QUEUED'::"JobStatus"
                            END,
                            queue_generation = CASE
                                WHEN ${job.cancelRequested}
                                    THEN queue_generation
                                ELSE queue_generation + 1
                            END,
                            finished_at = CASE
                                WHEN ${job.cancelRequested}
                                    THEN clock_timestamp()
                                ELSE NULL
                            END,
                            last_error = CASE
                                WHEN ${job.cancelRequested}
                                    THEN 'Job cancellation requested before scheduling'
                                ELSE last_error
                            END,
                            updated_at = clock_timestamp()
                        WHERE
                            id = ${job.jobId}::uuid
                            AND status = 'SCHEDULED'
                        RETURNING
                            id AS "jobId",
                            queue_generation AS "queueGeneration",
                            status::text AS status;
                    `;

                    const updatedJob = updatedJobs[0];

                    if (!updatedJob) {
                        continue;
                    }

                    if (updatedJob.status === "CANCELLED") {
                        await tx.jobLog.create({
                            data: {
                                jobId: updatedJob.jobId,
                                event: "JOB_CANCELLED",
                                message: "Scheduled job cancelled before queueing",
                                metadata: {
                                    previousStatus: "SCHEDULED",
                                },
                            },
                        });

                        cancelledCount++;
                        continue;
                    }

                    await outboxRepository.createOutboxEvent(tx, {
                        jobId: updatedJob.jobId,
                        eventType: OUTBOX_EVENT_TYPES.JOB_QUEUED,
                        dedupeKey: buildJobQueueDedupeKey(
                            updatedJob.jobId,
                            updatedJob.queueGeneration,
                        ),
                        payload: {
                            jobId: updatedJob.jobId,
                            type: job.type,
                            queueName: job.queueName,
                            payload: job.payload,
                            queueGeneration: updatedJob.queueGeneration,
                        },
                    });

                    jobIds.push(updatedJob.jobId);
                }

                return {
                    processedCount: jobIds.length,
                    cancelledCount,
                    jobIds,
                };
            },
            {
                maxWait: 10_000,
                timeout: 30_000,
            },
        );
    },

    async scheduleDueRetries(
        batchSize: number,
    ): Promise<ScheduleDueJobsResult> {
        if (!Number.isInteger(batchSize) || batchSize < 1) {
            throw new Error("Batch size must be a positive integer");
        }

        return prisma.$transaction(
            async (tx) => {
                const dueJobs = await tx.$queryRaw<
                    Array<DueRetryJob & { cancelRequested: boolean }>
                >`
                    SELECT
                        id AS "jobId",
                        type,
                        queue_name AS "queueName",
                        payload,
                        (cancel_requested_at IS NOT NULL) AS "cancelRequested"
                    FROM jobs
                    WHERE
                        status = 'RETRYING'
                        AND (
                            cancel_requested_at IS NOT NULL
                            OR next_run_at <= clock_timestamp()
                        )
                    ORDER BY
                        CASE
                            WHEN cancel_requested_at IS NOT NULL THEN 0
                            ELSE 1
                        END,
                        next_run_at ASC
                    LIMIT ${batchSize}
                    FOR UPDATE SKIP LOCKED;
                `;

                const jobIds: string[] = [];
                let cancelledCount = 0;

                for (const job of dueJobs) {
                    const updatedJobs = await tx.$queryRaw<
                        Array<{
                            jobId: string;
                            queueGeneration: number;
                            status: "QUEUED" | "CANCELLED";
                        }>
                    >`
                        UPDATE jobs
                        SET
                            status = CASE
                                WHEN ${job.cancelRequested}
                                    THEN 'CANCELLED'::"JobStatus"
                                ELSE 'QUEUED'::"JobStatus"
                            END,
                            queue_generation = CASE
                                WHEN ${job.cancelRequested}
                                    THEN queue_generation
                                ELSE queue_generation + 1
                            END,
                            next_run_at = NULL,
                            finished_at = CASE
                                WHEN ${job.cancelRequested}
                                    THEN clock_timestamp()
                                ELSE NULL
                            END,
                            last_error = CASE
                                WHEN ${job.cancelRequested}
                                    THEN 'Job cancellation requested before retry scheduling'
                                ELSE last_error
                            END,
                            updated_at = clock_timestamp()
                        WHERE
                            id = ${job.jobId}::uuid
                            AND status = 'RETRYING'
                        RETURNING
                            id AS "jobId",
                            queue_generation AS "queueGeneration",
                            status::text AS status;
                    `;

                    const updatedJob = updatedJobs[0];

                    if (!updatedJob) {
                        continue;
                    }

                    if (updatedJob.status === "CANCELLED") {
                        await tx.jobLog.create({
                            data: {
                                jobId: updatedJob.jobId,
                                event: "JOB_CANCELLED",
                                message: "Retrying job cancelled before requeueing",
                                metadata: {
                                    previousStatus: "RETRYING",
                                },
                            },
                        });

                        cancelledCount++;
                        continue;
                    }

                    await outboxRepository.createOutboxEvent(tx, {
                        jobId: updatedJob.jobId,
                        eventType: OUTBOX_EVENT_TYPES.JOB_RETRY_QUEUED,
                        dedupeKey: buildJobQueueDedupeKey(
                            updatedJob.jobId,
                            updatedJob.queueGeneration,
                        ),
                        payload: {
                            jobId: updatedJob.jobId,
                            type: job.type,
                            queueName: job.queueName,
                            payload: job.payload,
                            queueGeneration: updatedJob.queueGeneration,
                        },
                    });

                    jobIds.push(updatedJob.jobId);
                }

                return {
                    processedCount: jobIds.length,
                    cancelledCount,
                    jobIds,
                };
            },
            {
                maxWait: 10_000,
                timeout: 30_000,
            },
        );
    },
};
