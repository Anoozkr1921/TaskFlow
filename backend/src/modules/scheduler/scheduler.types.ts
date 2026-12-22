import type { JsonValue } from "../../utils/json.util.js";

export interface DueScheduledJob {
    jobId: string;
    type: string;
    queueName: string;
    payload: JsonValue;
}

export interface DueRetryJob {
    jobId: string;
    type: string;
    queueName: string;
    payload: JsonValue;
}

export interface ScheduleDueJobsResult {
    processedCount: number;
    cancelledCount: number;
    jobIds: string[];
}
export interface SchedulerRunResult {
    scheduledJobs: ScheduleDueJobsResult;
    retriedJobs: ScheduleDueJobsResult;
    recoveredJobs: RecoverExpiredLeasesResult;
    totalProcessed: number;
}

export interface RecoverExpiredLeasesResult {
    processedCount: number;
    retriedCount: number;
    deadLetteredCount: number;
    cancelledCount: number;
    jobIds: string[];
}