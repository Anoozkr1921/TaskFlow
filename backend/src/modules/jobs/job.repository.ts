import { prisma } from "../../config/database.js";
import { env } from "../../config/env.js";
import { calculateRetryDelayMs } from "./job-retry.util.js";
import { serializeJson } from "../../utils/json.util.js";

import type {
    ClaimJobInput,
    ClaimJobResult,
    ClaimedJob,
    StartExecutionInput,
    StartedJob,
    RenewLeaseInput,
    RenewLeaseResult,
    CompleteExecutionInput,
    CompletedJob,
    FailExecutionInput,
    FailedExecutionResult,
} from "./job.types.js";
export const jobRepository = {
    /**
     * Atomically claims a queued job for a worker.
     *
     * A job can be claimed when:
     * - Its status is QUEUED.
     * - Its attempts have not reached maxAttempts.
     * - It has no lease or its existing lease has expired.
     *
     * Returns null when the job cannot be claimed.
     */
    async claimJob(
        input: ClaimJobInput,
    ): Promise<ClaimJobResult> {
        const claimedJobs = await prisma.$queryRaw<ClaimedJob[]>`
        WITH candidate AS (
            SELECT id
            FROM jobs
            WHERE
                id = ${input.jobId}::uuid
                AND status = 'QUEUED'
                AND queue_generation = ${input.queueGeneration}
                AND attempts < "maxAttempts"
                AND (
                    locked_until IS NULL
                    OR locked_until <= clock_timestamp()
                )
            FOR UPDATE SKIP LOCKED
        )
        UPDATE jobs AS job
        SET
            locked_by = ${input.workerId},
            locked_until = clock_timestamp() +
                (${env.JOB_LEASE_DURATION_MS} * INTERVAL '1 millisecond'),
            execution_generation = job.execution_generation + 1,
            updated_at = clock_timestamp()
        FROM candidate
        WHERE job.id = candidate.id
        RETURNING
            job.id AS "jobId",
            job.locked_by AS "workerId",
            job.type,
            job.queue_name AS "queueName",
            job.payload,
            job.attempts,
            job."maxAttempts" AS "maxAttempts",
            job.execution_generation AS "executionGeneration",
            job.locked_until AS "leaseExpiresAt";
    `;

        return claimedJobs[0] ?? null;
    },

    async claimAndStartExecution(
        input: ClaimJobInput,
    ): Promise<StartedJob | null> {
        return prisma.$transaction(
            async (tx) => {
                const startedJobs = await tx.$queryRaw<StartedJob[]>`
                WITH candidate AS (
                    SELECT id
                    FROM jobs
                    WHERE
                        id = ${input.jobId}::uuid
                        AND status = 'QUEUED'
                        AND queue_generation = ${input.queueGeneration}
                        AND attempts < "maxAttempts"
                        AND (
                            locked_until IS NULL
                            OR locked_until <= clock_timestamp()
                        )
                    FOR UPDATE SKIP LOCKED
                )
                UPDATE jobs AS job
                SET
                    status = 'PROCESSING',
                    locked_by = ${input.workerId},
                    locked_until = clock_timestamp() +
                        (${env.JOB_LEASE_DURATION_MS} * INTERVAL '1 millisecond'),
                    execution_generation = job.execution_generation + 1,
                    attempts = job.attempts + 1,
                    started_at = COALESCE(
                        job.started_at,
                        clock_timestamp()
                    ),
                    last_attempt_at = clock_timestamp(),
                    updated_at = clock_timestamp()
                FROM candidate
                WHERE job.id = candidate.id
                RETURNING
                    job.id AS "jobId",
                    job.locked_by AS "workerId",
                    job.type,
                    job.queue_name AS "queueName",
                    job.payload,
                    job.attempts,
                    job."maxAttempts" AS "maxAttempts",
                    job.execution_generation AS "executionGeneration",
                    job.locked_until AS "leaseExpiresAt",
                    job.started_at AS "startedAt",
                    job.last_attempt_at AS "lastAttemptAt";
            `;

                const startedJob = startedJobs[0];

                if (!startedJob) {
                    return null;
                }

                await tx.jobLog.create({
                    data: {
                        jobId: startedJob.jobId,
                        event: "JOB_EXECUTION_STARTED",
                        message: "Job execution started",
                        metadata: {
                            workerId: startedJob.workerId,
                            executionGeneration:
                                startedJob.executionGeneration,
                            attempt: startedJob.attempts,
                        },
                    },
                });

                return startedJob;
            },
            {
                maxWait: 10_000,
                timeout: 30_000,
            },
        );
    },

    /**
 * Starts execution for a previously claimed job.
 *
 * Validates worker ownership, fencing generation,
 * lease validity, status, and remaining attempts.
 *
 * Returns null if the worker no longer has authority
 * to start execution.
 */
    async startExecution(
        input: StartExecutionInput,
    ): Promise<StartedJob | null> {
        return prisma.$transaction(async (tx) => {
            const startedJobs = await tx.$queryRaw<StartedJob[]>`
                UPDATE jobs
                SET
                    status = 'PROCESSING',
                    attempts = attempts + 1,
                    started_at = COALESCE(
                        started_at,
                        clock_timestamp()
                    ),
                    last_attempt_at = clock_timestamp(),
                    updated_at = clock_timestamp()
                WHERE
                    id = ${input.jobId}::uuid
                    AND status = 'QUEUED'
                    AND locked_by = ${input.workerId}
                    AND execution_generation = ${input.executionGeneration}
                    AND locked_until > clock_timestamp()
                    AND attempts < "maxAttempts"
                RETURNING
                    id AS "jobId",
                    locked_by AS "workerId",
                    type,
                    queue_name AS "queueName",
                    payload,
                    attempts,
                    "maxAttempts" AS "maxAttempts",
                    execution_generation AS "executionGeneration",
                    locked_until AS "leaseExpiresAt",
                    started_at AS "startedAt",
                    last_attempt_at AS "lastAttemptAt";
            `;

            const startedJob = startedJobs[0];

            if (!startedJob) {
                return null;
            }

            await tx.jobLog.create({
                data: {
                    jobId: startedJob.jobId,
                    event: "JOB_EXECUTION_STARTED",
                    message: "Job execution started",
                    metadata: {
                        workerId: startedJob.workerId,
                        executionGeneration:
                            startedJob.executionGeneration,
                        attempt: startedJob.attempts,
                    },
                },
            });

            return startedJob;
        });
    },
    /**
 * Renews the lease of a currently executing job.
 *
 * Renewal is permitted only when:
 * - The job is PROCESSING.
 * - The worker still owns the job.
 * - The execution generation matches.
 * - The existing lease has not expired.
 *
 * Returns null if the worker has lost ownership.
 */
    async renewLease(
        input: RenewLeaseInput,
    ): Promise<RenewLeaseResult | null> {
        const renewedJobs = await prisma.$queryRaw<RenewLeaseResult[]>`
        UPDATE jobs
        SET
            locked_until = clock_timestamp() +
                (${env.JOB_LEASE_DURATION_MS} * INTERVAL '1 millisecond'),
            updated_at = clock_timestamp()
        WHERE
            id = ${input.jobId}::uuid
            AND status = 'PROCESSING'
            AND locked_by = ${input.workerId}
            AND execution_generation = ${input.executionGeneration}
            AND locked_until > clock_timestamp()
        RETURNING
            id AS "jobId",
            locked_by AS "workerId",
            execution_generation AS "executionGeneration",
            locked_until AS "leaseExpiresAt";
    `;

        return renewedJobs[0] ?? null;
    },
    /**
 * Marks a currently executing job as completed.
 *
 * Validates worker ownership, fencing generation,
 * lease validity, and current job status.
 *
 * Updates the job and creates its completion log
 * within the same database transaction.
 *
 * Returns null if the worker has lost authority.
 */
    async completeExecution(
        input: CompleteExecutionInput,
    ): Promise<CompletedJob | null> {
        const serializedResult = serializeJson(input.result);
        return prisma.$transaction(async (tx) => {
            const completedJobs = await tx.$queryRaw<CompletedJob[]>`
            UPDATE jobs
            SET
                status = 'COMPLETED',
                result = ${serializedResult}::jsonb,
                finished_at = clock_timestamp(),
                locked_by = NULL,
                locked_until = NULL,
                updated_at = clock_timestamp()
            WHERE
                id = ${input.jobId}::uuid
                AND status = 'PROCESSING'
                AND locked_by = ${input.workerId}
                AND execution_generation = ${input.executionGeneration}
                AND locked_until > clock_timestamp()
            RETURNING
                id AS "jobId",
                status::text AS status,
                finished_at AS "finishedAt";
        `;

            const completedJob = completedJobs[0];

            if (!completedJob) {
                return null;
            }

            await tx.jobLog.create({
                data: {
                    jobId: completedJob.jobId,
                    event: "JOB_COMPLETED",
                    message: "Job execution completed successfully",
                    metadata: {
                        workerId: input.workerId,
                        executionGeneration: input.executionGeneration,
                    },
                },
            });

            return completedJob;
        });
    },
    /**
 * Records a job execution failure.
 *
 * Determines whether the job should be retried,
 * permanently failed, or moved to the dead-letter state.
 *
 * Validates worker ownership, fencing generation,
 * lease validity, and current job status.
 */
    async failExecution(
        input: FailExecutionInput,
    ): Promise<FailedExecutionResult | null> {
        return prisma.$transaction(
            async (tx) => {
                // Lock the job and verify that this worker still owns
                // a valid execution lease.
                const eligibleJobs = await tx.$queryRaw<
                    Array<{
                        attempts: number;
                        maxAttempts: number;
                    }>
                >`
                SELECT
                    attempts,
                    "maxAttempts" AS "maxAttempts"
                FROM jobs
                WHERE
                    id = ${input.jobId}::uuid
                    AND status = 'PROCESSING'
                    AND locked_by = ${input.workerId}
                    AND execution_generation = ${input.executionGeneration}
                    AND locked_until > clock_timestamp()
                FOR UPDATE;
            `;

                const eligibleJob = eligibleJobs[0];

                if (!eligibleJob) {
                    return null;
                }

                // Determine whether another execution attempt is allowed.
                const shouldRetry =
                    input.retryable &&
                    eligibleJob.attempts < eligibleJob.maxAttempts;

                // Calculate exponential backoff with full jitter.
                const retryDelayMs = shouldRetry
                    ? calculateRetryDelayMs(
                        eligibleJob.attempts,
                        env.JOB_RETRY_BASE_DELAY_MS,
                        env.JOB_RETRY_MAX_DELAY_MS,
                    )
                    : null;

                const failedJobs = await tx.$queryRaw<
                    FailedExecutionResult[]
                >`
                UPDATE jobs
                SET
                    status = CASE
                        WHEN ${input.retryable} = FALSE
                            THEN 'FAILED'::"JobStatus"
                        WHEN attempts >= "maxAttempts"
                            THEN 'DEAD_LETTER'::"JobStatus"
                        ELSE 'RETRYING'::"JobStatus"
                    END,
                    last_error = ${input.error},
                    finished_at = CASE
                        WHEN ${input.retryable} = FALSE
                            OR attempts >= "maxAttempts"
                        THEN clock_timestamp()
                        ELSE NULL
                    END,
                    next_run_at = CASE
                        WHEN ${shouldRetry}
                        THEN clock_timestamp()
                            + (${retryDelayMs} * INTERVAL '1 millisecond')
                        ELSE NULL
                    END,
                    locked_by = NULL,
                    locked_until = NULL,
                    updated_at = clock_timestamp()
                WHERE
                    id = ${input.jobId}::uuid
                    AND status = 'PROCESSING'
                    AND locked_by = ${input.workerId}
                    AND execution_generation = ${input.executionGeneration}
                    AND locked_until > clock_timestamp()
                RETURNING
                    id AS "jobId",
                    status::text AS status,
                    attempts,
                    "maxAttempts" AS "maxAttempts",
                    finished_at AS "finishedAt",
                    next_run_at AS "nextRunAt";
            `;

                const failedJob = failedJobs[0];

                if (!failedJob) {
                    return null;
                }

                // Persist the failure event in the same transaction.
                await tx.jobLog.create({
                    data: {
                        jobId: failedJob.jobId,
                        event: "JOB_EXECUTION_FAILED",
                        message: "Job execution failed",
                        metadata: {
                            workerId: input.workerId,
                            executionGeneration: input.executionGeneration,
                            attempts: failedJob.attempts,
                            maxAttempts: failedJob.maxAttempts,
                            retryable: input.retryable,
                            error: input.error,
                            resultingStatus: failedJob.status,
                            nextRunAt: failedJob.nextRunAt?.toISOString() ?? null,
                            retryDelayMs,
                        },
                    },
                });

                return failedJob;
            },
            {
                maxWait: 10_000,
                timeout: 30_000,
            },
        );
    },
};