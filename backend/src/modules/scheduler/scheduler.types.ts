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
    jobIds: string[];
}
export interface SchedulerRunResult {
    scheduledJobs: ScheduleDueJobsResult;
    retriedJobs: ScheduleDueJobsResult;
    totalProcessed: number;
}