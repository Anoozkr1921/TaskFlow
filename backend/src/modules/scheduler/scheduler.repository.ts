
import { prisma } from "../../config/database.js";

import { outboxRepository } from "../outbox/outbox.repository.js";
import { OUTBOX_EVENT_TYPES } from "../outbox/outbox.constants.js";
import { buildJobQueueDedupeKey } from "../outbox/outbox.util.js";

import type {
    DueScheduledJob,
    ScheduleDueJobsResult,
    DueRetryJob
} from "./scheduler.types.js";

export const schedulerRepository = {
    async scheduleDueJobs(
        batchSize: number,
    ): Promise<ScheduleDueJobsResult> {
        if (!Number.isInteger(batchSize) || batchSize < 1) {
            throw new Error("Batch size must be a positive integer");
        }

        return prisma.$transaction(async (tx) => {
            const dueJobs = await tx.$queryRaw<DueScheduledJob[]>`
                SELECT
                    id AS "jobId",
                    type,
                    queue_name AS "queueName",
                    payload
                FROM jobs
                WHERE
                    status = 'SCHEDULED'
                    AND scheduled_at <= clock_timestamp()
                ORDER BY scheduled_at ASC
                LIMIT ${batchSize}
                FOR UPDATE SKIP LOCKED;
            `;

            const jobIds: string[] = [];

            for (const job of dueJobs) {
                const updatedJobs = await tx.$queryRaw<
                    { jobId: string; queueGeneration: number }[]
                >`
                    UPDATE jobs
                    SET
                        status = 'QUEUED',
                        queue_generation = queue_generation + 1,
                        updated_at = clock_timestamp()
                    WHERE
                        id = ${job.jobId}::uuid
                        AND status = 'SCHEDULED'
                    RETURNING
                        id AS "jobId",
                        queue_generation AS "queueGeneration";
                `;

                const updatedJob = updatedJobs[0];

                if (!updatedJob) {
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
                jobIds,
            };
        },
            {
                maxWait: 10_000,
                timeout: 30_000,
            },);
    },

    async scheduleDueRetries(
        batchSize: number,
    ): Promise<ScheduleDueJobsResult> {
        if (!Number.isInteger(batchSize) || batchSize < 1) {
            throw new Error("Batch size must be a positive integer");
        }

        return prisma.$transaction(
            async (tx) => {
                const dueJobs = await tx.$queryRaw<DueRetryJob[]>`
                SELECT
                    id AS "jobId",
                    type,
                    queue_name AS "queueName",
                    payload
                FROM jobs
                WHERE
                    status = 'RETRYING'
                    AND next_run_at <= clock_timestamp()
                ORDER BY next_run_at ASC
                LIMIT ${batchSize}
                FOR UPDATE SKIP LOCKED;
            `;

                const jobIds: string[] = [];

                for (const job of dueJobs) {
                    const updatedJobs = await tx.$queryRaw<
                        { jobId: string; queueGeneration: number }[]
                    >`
                    UPDATE jobs
                    SET
                        status = 'QUEUED',
                        queue_generation = queue_generation + 1,
                        updated_at = clock_timestamp()
                    WHERE
                        id = ${job.jobId}::uuid
                        AND status = 'RETRYING'
                    RETURNING
                        id AS "jobId",
                        queue_generation AS "queueGeneration";
                `;

                    const updatedJob = updatedJobs[0];

                    if (!updatedJob) {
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
