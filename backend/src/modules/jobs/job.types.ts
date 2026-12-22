
import { JsonValue } from "../../utils/json.util.js";
/**
 * Input required to claim a job for execution.
 */
export interface ClaimJobInput {
    jobId: string;
    workerId: string;
    queueGeneration: number;
}
/**
 * Identifies the worker that currently owns a job.
 *
 * executionGeneration acts as a fencing token.
 * Every execution operation must carry this context.
 */
export interface WorkerExecutionContext {
    jobId: string;
    workerId: string;
    executionGeneration: number;
}

/**
 * Job data returned after a successful claim.
 */
export interface ClaimedJob extends WorkerExecutionContext {
    type: string;
    queueName: string;
    payload: unknown;

    attempts: number;
    maxAttempts: number;

    leaseExpiresAt: Date;
}

/**
 * A claim can either succeed or fail normally.
 */
export type ClaimJobResult = ClaimedJob | null;

/**
 * Input required to start executing a claimed job.
 */
export type StartExecutionInput = WorkerExecutionContext;

/**
 * Job data returned after execution successfully starts.
 */
export interface StartedJob extends ClaimedJob {
    startedAt: Date;
    lastAttemptAt: Date;
}
/**
 * Input required to renew a worker's job lease.
 */
export type RenewLeaseInput = WorkerExecutionContext;
/**
 * Result returned after a successful lease renewal.
 */
export interface RenewLeaseResult {
    jobId: string;
    workerId: string;
    executionGeneration: number;
    leaseExpiresAt: Date;
}

/**
 * Input required to mark a job as successfully completed.
 */
export interface CompleteExecutionInput
    extends WorkerExecutionContext {
    result: JsonValue;
}

/**
 * Result returned after successful job completion.
 */
export interface CompletedJob {
    jobId: string;
    status: "COMPLETED";
    finishedAt: Date;
}
/**
 * Input required to record a job execution failure.
 */
export interface FailExecutionInput
    extends WorkerExecutionContext {
    error: string;
    retryable: boolean;
}

/**
 * Result returned after recording an execution failure.
 */
export interface FailedExecutionResult {
    jobId: string;
    status: "FAILED" | "DEAD_LETTER" | "RETRYING";
    attempts: number;
    maxAttempts: number;
    finishedAt: Date | null;
    nextRunAt: Date | null;
}