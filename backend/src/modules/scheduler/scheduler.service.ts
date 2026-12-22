
import { schedulerRepository } from "./scheduler.repository.js";

import type { SchedulerRunResult } from "./scheduler.types.js";

export const schedulerService = {
    async runScheduler(batchSize: number): Promise<SchedulerRunResult> {
        // 1. Recover jobs abandoned by workers whose leases expired.
        const recoveredJobs =
            await schedulerRepository.recoverExpiredLeases(batchSize);

        // 2. Schedule jobs whose scheduled time has arrived.
        const scheduledJobs =
            await schedulerRepository.scheduleDueJobs(batchSize);

        // 3. Queue retries whose retry time has arrived.
        const retriedJobs =
            await schedulerRepository.scheduleDueRetries(batchSize);

        return {
            recoveredJobs,
            scheduledJobs,
            retriedJobs,
            totalProcessed:
                recoveredJobs.processedCount +
                scheduledJobs.processedCount +
                scheduledJobs.cancelledCount +
                retriedJobs.processedCount +
                retriedJobs.cancelledCount,
        };
    },
};
