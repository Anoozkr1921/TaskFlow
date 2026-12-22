
import { jobRepository } from "../jobs/job.repository.js";
import type {
    CompletedJob,
    FailedExecutionResult,
    StartedJob,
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

    const heartbeat = startWorkerLeaseHeartbeat(
        {
            jobId: job.jobId,
            workerId: job.workerId,
            executionGeneration: job.executionGeneration,
        },
        controller,
    );

    const executionOutcome = await executeJobHandler(job, controller.signal)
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

    // Never persist an outcome after losing execution authority.
    if (heartbeat.getFailure() !== null || controller.signal.aborted) {
        return { status: "LEASE_LOST" };
    }

    if (!executionOutcome.success) {
        const failedJob = await jobRepository.failExecution({
            jobId: job.jobId,
            workerId: job.workerId,
            executionGeneration: job.executionGeneration,
            error: getJobErrorMessage(executionOutcome.error),
            retryable: isRetryableJobError(executionOutcome.error),
        });

        if (!failedJob) {
            return { status: "LEASE_LOST" };
        }

        return { status: "FAILED", job: failedJob };
    }
    const completedJob = await jobRepository.completeExecution({
        jobId: job.jobId,
        workerId: job.workerId,
        executionGeneration: job.executionGeneration,
        result: executionOutcome.result,
    });

    if (!completedJob) {
        return { status: "LEASE_LOST" };
    }

    return { status: "COMPLETED", job: completedJob };
}
