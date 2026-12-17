/**
 * Builds a unique deduplication key for a job queueing cycle.
 */
export function buildJobQueueDedupeKey(
    jobId: string,
    queueGeneration: number,
): string {
    if (!jobId.trim()) {
        throw new Error("Job ID cannot be empty");
    }

    if (!Number.isInteger(queueGeneration) || queueGeneration < 1) {
        throw new Error("Queue generation must be a positive integer");
    }

    return `job:${jobId}:queue:${queueGeneration}`;
}