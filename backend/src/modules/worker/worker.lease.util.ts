
import { env } from "../../config/env.js";
import { jobRepository } from "../jobs/job.repository.js";
import type { WorkerExecutionContext } from "../jobs/job.types.js";

export interface WorkerLeaseHeartbeat {
    stop(): Promise<void>;
    getFailure(): unknown | null;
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

    function scheduleNextRenewal(): void {
        if (stopped || controller.signal.aborted || failure !== null) {
            return;
        }

        timer = setTimeout(() => {
            timer = undefined;

            renewalInProgress = renewLease();
            void renewalInProgress;
        }, intervalMs);
    }

    async function renewLease(): Promise<void> {
        try {
            const renewedLease = await jobRepository.renewLease(context);

            if (!renewedLease) {
                throw new Error(
                    `Worker lease lost for job: ${context.jobId}`,
                );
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

    scheduleNextRenewal();

    return {
        async stop(): Promise<void> {
            stopped = true;

            if (timer !== undefined) {
                clearTimeout(timer);
                timer = undefined;
            }

            // Do not leave an active database renewal behind.
            if (renewalInProgress !== null) {
                await renewalInProgress;
            }
        },

        getFailure(): unknown | null {
            return failure;
        },
    };
}
