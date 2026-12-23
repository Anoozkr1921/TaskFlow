
import { jobRepository } from "../jobs/job.repository.js";
import type {
    CompletedJob,
    FailedExecutionResult,
    StartedJob,
    CancelledExecutionResult,
} from "../jobs/job.types.js";

import {
    getJobErrorMessage,
    isRetryableJobError,
} from "./worker.errors.js";

import { executeJobHandler } from "./worker.executor.js";
import { startWorkerLeaseHeartbeat } from "./worker.lease.util.js";

export type WorkerExecutionResult =
    | { status: "COMPLETED"; job: CompletedJob }
    | { status: "FAILED"; job: FailedExecutionResult }
    | { status: "CANCELLED"; job: CancelledExecutionResult }
    | { status: "LEASE_LOST" };

export async function executeStartedJob(
    job: StartedJob,
    signal: AbortSignal,
): Promise<WorkerExecutionResult> {
    const controller = new AbortController();

    const abortHandler = (): void => {
        controller.abort(signal.reason);
    };

    if (signal.aborted) {
        controller.abort(signal.reason);
    } else {
        signal.addEventListener("abort", abortHandler, { once: true });
    }

    if (controller.signal.aborted) {
        signal.removeEventListener("abort", abortHandler);
        return { status: "LEASE_LOST" };
    }

    const executionContext = {
        jobId: job.jobId,
        workerId: job.workerId,
        executionGeneration: job.executionGeneration,
    };

    const heartbeat = startWorkerLeaseHeartbeat(
        executionContext,
        controller,
    );

    const executionOutcome = await executeJobHandler(
        job,
        controller.signal,
    )
        .then((result) => ({
            success: true as const,
            result,
        }))
        .catch((error: unknown) => ({
            success: false as const,
            error,
        }));

    // Stop and await any renewal already in progress.
    await heartbeat.stop();

    signal.removeEventListener("abort", abortHandler);

    // A failed renewal means this worker no longer has authority.
    if (heartbeat.getFailure() !== null) {
        return { status: "LEASE_LOST" };
    }

    // Cancellation is different from losing the lease.
    if (heartbeat.isCancellationRequested()) {
        const cancelledJob = await jobRepository.cancelExecution(
            executionContext,
        );

        if (!cancelledJob) {
            return { status: "LEASE_LOST" };
        }

        return {
            status: "CANCELLED",
            job: cancelledJob,
        };
    }

    // An external abort (for example, worker shutdown) is not
    // automatically a user cancellation.
    if (controller.signal.aborted) {
        return { status: "LEASE_LOST" };
    }

    if (!executionOutcome.success) {
        const failedJob = await jobRepository.failExecution({
            ...executionContext,
            error: getJobErrorMessage(executionOutcome.error),
            retryable: isRetryableJobError(executionOutcome.error),
        });

        if (!failedJob) {
            return { status: "LEASE_LOST" };
        }

        if (failedJob.status === "CANCELLED") {
            return {
                status: "CANCELLED",
                job: failedJob,
            };
        }

        return {
            status: "FAILED",
            job: failedJob,
        };
    }

    const completedJob = await jobRepository.completeExecution({
        ...executionContext,
        result: executionOutcome.result,
    });

    if (!completedJob) {
        return { status: "LEASE_LOST" };
    }

    if (completedJob.status === "CANCELLED") {
        return {
            status: "CANCELLED",
            job: completedJob,
        };
    }

    return {
        status: "COMPLETED",
        job: completedJob,
    };
}
