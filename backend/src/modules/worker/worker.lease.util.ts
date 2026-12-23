
import { env } from "../../config/env.js";
import { jobRepository } from "../jobs/job.repository.js";
import type { WorkerExecutionContext } from "../jobs/job.types.js";

export interface WorkerLeaseHeartbeat {
    stop(): Promise<void>;
    getFailure(): unknown | null;
    isCancellationRequested(): boolean;
}

export function startWorkerLeaseHeartbeat(
    context: WorkerExecutionContext,
    controller: AbortController,
): WorkerLeaseHeartbeat {
    const intervalMs = env.JOB_LEASE_RENEW_INTERVAL_MS;

    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let renewalInProgress: Promise<void> | null = null;
    let failure: unknown | null = null;
    let cancellationRequested = false;

    function clearPendingTimer(): void {
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
    }

    function handleAbort(): void {
        stopped = true;
        clearPendingTimer();
    }

    function scheduleNextRenewal(): void {
        if (
            stopped ||
            controller.signal.aborted ||
            failure !== null ||
            cancellationRequested
        ) {
            return;
        }

        timer = setTimeout(() => {
            timer = undefined;

            // An abort or stop may have happened before this callback ran.
            if (stopped || controller.signal.aborted) {
                return;
            }

            renewalInProgress = renewLease();
            void renewalInProgress;
        }, intervalMs);
    }

    async function renewLease(): Promise<void> {
        try {
            const result = await jobRepository.renewLease(context);

            if (result === null) {
                throw new Error(
                    `Worker lease lost for job: ${context.jobId}`,
                );
            }

            if (result.status === "CANCEL_REQUESTED") {
                cancellationRequested = true;

                controller.abort(
                    new Error(
                        `Cancellation requested for job: ${context.jobId}`,
                    ),
                );

                return;
            }
        } catch (error: unknown) {
            failure = error;
            controller.abort(error);
            return;
        } finally {
            renewalInProgress = null;
        }

        scheduleNextRenewal();
    }

    controller.signal.addEventListener("abort", handleAbort);

    scheduleNextRenewal();

    return {
        async stop() {
            stopped = true;
            clearPendingTimer();

            controller.signal.removeEventListener("abort", handleAbort);

            if (renewalInProgress !== null) {
                await renewalInProgress;
            }
        },

        getFailure() {
            return failure;
        },

        isCancellationRequested() {
            return cancellationRequested;
        },
    };
}
