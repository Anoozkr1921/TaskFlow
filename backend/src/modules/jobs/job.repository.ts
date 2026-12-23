
import { prisma } from "../../config/database.js";
import { env } from "../../config/env.js";
import { calculateRetryDelayMs } from "./job-retry.util.js";
import { serializeJson } from "../../utils/json.util.js";

import type {
    ClaimJobInput,
    StartedJob,
    RenewLeaseInput,
    RenewLeaseResult,
    CompleteExecutionInput,
    CompletedJob,
    FailExecutionInput,
    FailedExecutionResult,
    CancelExecutionInput,
    CancelledExecutionResult,
    RequestCancellationResult,
} from "./job.types.js";

export const jobRepository = {
    /**
     * Atomically claims and starts a queued job.
     *
     * The database remains the source of truth.
     * Queue generation prevents stale messages from claiming a job.
     * Execution generation acts as a fencing token.
     */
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
     * Requests cancellation of a job owned by a particular user.
     *
     * Non-processing jobs are cancelled immediately.
     * Processing jobs receive a cancellation request that
     * the active worker must detect and finalize.
     *
     * A row lock serializes cancellation against worker
     * completion, failure, and other cancellation requests.
     */
    async requestCancellation(
        jobId: string,
        userId: string,
    ): Promise<RequestCancellationResult | null> {
        return prisma.$transaction(
            async (tx) => {
                const jobs = await tx.$queryRaw<
                    Array<{
                        jobId: string;
                        status: string;
                        cancelRequestedAt: Date | null;
                        finishedAt: Date | null;
                    }>
                >`
                    SELECT
                        id AS "jobId",
                        status::text AS status,
                        cancel_requested_at AS "cancelRequestedAt",
                        finished_at AS "finishedAt"
                    FROM jobs
                    WHERE
                        id = ${jobId}::uuid
                        AND user_id = ${userId}::uuid
                    FOR UPDATE;
                `;

                const job = jobs[0];

                if (!job) {
                    return null;
                }

                if (job.status === "CANCELLED") {
                    return {
                        status: "ALREADY_CANCELLED",
                        jobId: job.jobId,
                        finishedAt: job.finishedAt,
                    };
                }

                const terminalStatuses = [
                    "COMPLETED",
                    "FAILED",
                    "DEAD_LETTER",
                ];

                if (terminalStatuses.includes(job.status)) {
                    return {
                        status: "NOT_CANCELLABLE",
                        jobId: job.jobId,
                        currentStatus: job.status,
                    };
                }

                if (job.status === "PROCESSING") {
                    if (job.cancelRequestedAt) {
                        return {
                            status: "CANCELLATION_REQUESTED",
                            jobId: job.jobId,
                            requestedAt: job.cancelRequestedAt,
                        };
                    }

                    const requestedJobs = await tx.$queryRaw<
                        Array<{ requestedAt: Date }>
                    >`
                        UPDATE jobs
                        SET
                            cancel_requested_at = clock_timestamp(),
                            updated_at = clock_timestamp()
                        WHERE
                            id = ${job.jobId}::uuid
                            AND status = 'PROCESSING'
                            AND cancel_requested_at IS NULL
                        RETURNING
                            cancel_requested_at AS "requestedAt";
                    `;

                    const requestedJob = requestedJobs[0];

                    if (!requestedJob) {
                        throw new Error(
                            "Failed to record job cancellation request",
                        );
                    }

                    await tx.jobLog.create({
                        data: {
                            jobId: job.jobId,
                            event: "JOB_CANCELLATION_REQUESTED",
                            message: "Job cancellation requested",
                            metadata: {
                                userId,
                            },
                        },
                    });

                    return {
                        status: "CANCELLATION_REQUESTED",
                        jobId: job.jobId,
                        requestedAt: requestedJob.requestedAt,
                    };
                }

                const cancelledJobs = await tx.$queryRaw<
                    Array<{ finishedAt: Date }>
                >`
                    UPDATE jobs
                    SET
                        status = 'CANCELLED',
                        cancel_requested_at = COALESCE(
                            cancel_requested_at,
                            clock_timestamp()
                        ),
                        finished_at = clock_timestamp(),
                        next_run_at = NULL,
                        locked_by = NULL,
                        locked_until = NULL,
                        updated_at = clock_timestamp()
                    WHERE
                        id = ${job.jobId}::uuid
                        AND status IN (
                            'PENDING',
                            'SCHEDULED',
                            'QUEUED',
                            'RETRYING'
                        )
                    RETURNING
                        finished_at AS "finishedAt";
                `;

                const cancelledJob = cancelledJobs[0];

                if (!cancelledJob) {
                    throw new Error(
                        "Failed to cancel job in its current state",
                    );
                }

                await tx.jobLog.create({
                    data: {
                        jobId: job.jobId,
                        event: "JOB_CANCELLED",
                        message: "Job cancelled before execution",
                        metadata: {
                            userId,
                            previousStatus: job.status,
                        },
                    },
                });

                return {
                    status: "CANCELLED",
                    jobId: job.jobId,
                    finishedAt: cancelledJob.finishedAt,
                };
            },
            {
                maxWait: 10_000,
                timeout: 30_000,
            },
        );
    },

    /**
     * Renews a worker's lease.
     *
     * Returns:
     * - RENEWED when the worker can continue.
     * - CANCEL_REQUESTED when cancellation must be handled.
     * - null when the worker has lost execution authority.
     *
     * The row lock prevents a cancellation request from
     * racing between the cancellation check and lease renewal.
     */
    async renewLease(
        input: RenewLeaseInput,
    ): Promise<RenewLeaseResult | null> {
        return prisma.$transaction(async (tx) => {
            const eligibleJobs = await tx.$queryRaw<
                Array<{
                    jobId: string;
                    cancelRequestedAt: Date | null;
                }>
            >`
                SELECT
                    id AS "jobId",
                    cancel_requested_at AS "cancelRequestedAt"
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

            if (eligibleJob.cancelRequestedAt !== null) {
                return {
                    status: "CANCEL_REQUESTED",
                };
            }

            const renewedJobs = await tx.$queryRaw<
                Array<{
                    jobId: string;
                    workerId: string;
                    executionGeneration: number;
                    leaseExpiresAt: Date;
                }>
            >`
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
                    AND cancel_requested_at IS NULL
                RETURNING
                    id AS "jobId",
                    locked_by AS "workerId",
                    execution_generation AS "executionGeneration",
                    locked_until AS "leaseExpiresAt";
            `;

            const renewedJob = renewedJobs[0];

            if (!renewedJob) {
                return null;
            }

            return {
                status: "RENEWED",
                ...renewedJob,
            };
        });
    },

    /**
     * Persists cancellation requested for an actively executing job.
     *
     * The worker must still own a valid lease and execution generation.
     */
    async cancelExecution(
        input: CancelExecutionInput,
    ): Promise<CancelledExecutionResult | null> {
        return prisma.$transaction(
            async (tx) => {
                const cancelledJobs = await tx.$queryRaw<
                    CancelledExecutionResult[]
                >`
                    UPDATE jobs
                    SET
                        status = 'CANCELLED',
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
                        AND cancel_requested_at IS NOT NULL
                    RETURNING
                        id AS "jobId",
                        status::text AS status,
                        finished_at AS "finishedAt";
                `;

                const cancelledJob = cancelledJobs[0];

                if (!cancelledJob) {
                    return null;
                }

                await tx.jobLog.create({
                    data: {
                        jobId: cancelledJob.jobId,
                        event: "JOB_CANCELLED",
                        message: "Job execution cancelled",
                        metadata: {
                            workerId: input.workerId,
                            executionGeneration:
                                input.executionGeneration,
                        },
                    },
                });

                return cancelledJob;
            },
            {
                maxWait: 10_000,
                timeout: 30_000,
            },
        );
    },

    /**
     * Completes a job, unless cancellation was requested first.
     *
     * A cancellation request takes precedence over successful completion.
     */
    async completeExecution(
        input: CompleteExecutionInput,
    ): Promise<CompletedJob | CancelledExecutionResult | null> {
        const serializedResult = serializeJson(input.result);

        return prisma.$transaction(
            async (tx) => {
                const finalizedJobs = await tx.$queryRaw<
                    Array<{
                        jobId: string;
                        status: "COMPLETED" | "CANCELLED";
                        finishedAt: Date;
                    }>
                >`
                    UPDATE jobs
                    SET
                        status = CASE
                            WHEN cancel_requested_at IS NOT NULL
                                THEN 'CANCELLED'::"JobStatus"
                            ELSE 'COMPLETED'::"JobStatus"
                        END,
                        result = CASE
                            WHEN cancel_requested_at IS NOT NULL
                                THEN result
                            ELSE ${serializedResult}::jsonb
                        END,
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

                const finalizedJob = finalizedJobs[0];

                if (!finalizedJob) {
                    return null;
                }

                const wasCancelled =
                    finalizedJob.status === "CANCELLED";

                await tx.jobLog.create({
                    data: {
                        jobId: finalizedJob.jobId,
                        event: wasCancelled
                            ? "JOB_CANCELLED"
                            : "JOB_COMPLETED",
                        message: wasCancelled
                            ? "Job execution cancelled before completion"
                            : "Job execution completed successfully",
                        metadata: {
                            workerId: input.workerId,
                            executionGeneration:
                                input.executionGeneration,
                        },
                    },
                });

                return finalizedJob;
            },
            {
                maxWait: 10_000,
                timeout: 30_000,
            },
        );
    },

    /**
     * Records a job execution failure.
     *
     * Cancellation takes precedence if a cancellation request
     * was committed before this worker acquired the row lock.
     *
     * Otherwise, the existing retry and dead-letter rules apply.
     */
    async failExecution(
        input: FailExecutionInput,
    ): Promise<
        FailedExecutionResult | CancelledExecutionResult | null
    > {
        return prisma.$transaction(
            async (tx) => {
                const eligibleJobs = await tx.$queryRaw<
                    Array<{
                        attempts: number;
                        maxAttempts: number;
                        cancelRequestedAt: Date | null;
                    }>
                >`
                    SELECT
                        attempts,
                        "maxAttempts" AS "maxAttempts",
                        cancel_requested_at AS "cancelRequestedAt"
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

                if (eligibleJob.cancelRequestedAt !== null) {
                    const cancelledJobs = await tx.$queryRaw<
                        CancelledExecutionResult[]
                    >`
                        UPDATE jobs
                        SET
                            status = 'CANCELLED',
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
                            AND cancel_requested_at IS NOT NULL
                        RETURNING
                            id AS "jobId",
                            status::text AS status,
                            finished_at AS "finishedAt";
                    `;

                    const cancelledJob = cancelledJobs[0];

                    if (!cancelledJob) {
                        return null;
                    }

                    await tx.jobLog.create({
                        data: {
                            jobId: cancelledJob.jobId,
                            event: "JOB_CANCELLED",
                            message: "Job execution cancelled after cancellation request",
                            metadata: {
                                workerId: input.workerId,
                                executionGeneration:
                                    input.executionGeneration,
                            },
                        },
                    });

                    return cancelledJob;
                }

                const shouldRetry =
                    input.retryable &&
                    eligibleJob.attempts < eligibleJob.maxAttempts;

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
                        AND cancel_requested_at IS NULL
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
                            nextRunAt:
                                failedJob.nextRunAt?.toISOString() ?? null,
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
