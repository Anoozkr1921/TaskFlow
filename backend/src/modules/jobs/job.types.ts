
import type { JsonValue } from "../../utils/json.util.js";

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
 * executionGeneration acts as a fencing token.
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
 * Job data returned after execution successfully starts.
 */
export interface StartedJob extends ClaimedJob {
    startedAt: Date;
    lastAttemptAt: Date;
}

/**
 * Result of renewing a worker's lease.
 */
export type RenewLeaseResult =
    | {
        status: "RENEWED";
        jobId: string;
        workerId: string;
        executionGeneration: number;
        leaseExpiresAt: Date;
    }
    | {
        status: "CANCEL_REQUESTED";
    };

/**
 * Input required to renew a worker's job lease.
 */
export type RenewLeaseInput = WorkerExecutionContext;

/**
 * Input required to mark a job as successfully completed.
 */
export interface CompleteExecutionInput extends WorkerExecutionContext {
    result: JsonValue;
}

export interface CompletedJob {
    jobId: string;
    status: "COMPLETED";
    finishedAt: Date;
}

/**
 * Result when completion is replaced by cancellation.
 */
export interface CancelledExecutionResult {
    jobId: string;
    status: "CANCELLED";
    finishedAt: Date;
}

/**
 * Input required to record a job execution failure.
 */
export interface FailExecutionInput extends WorkerExecutionContext {
    error: string;
    retryable: boolean;
}

export interface FailedExecutionResult {
    jobId: string;
    status: "FAILED" | "DEAD_LETTER" | "RETRYING";
    attempts: number;
    maxAttempts: number;
    finishedAt: Date | null;
    nextRunAt: Date | null;
}

/**
 * Possible outcomes when a worker finishes an execution.
 */
export type ExecutionFinalizationResult =
    | CompletedJob
    | FailedExecutionResult
    | CancelledExecutionResult;

/**
 * Input required to persist cancellation from an active worker.
 */
export type CancelExecutionInput = WorkerExecutionContext;

/**
 * Result of an API cancellation request.
 */
export type RequestCancellationResult =
    | {
        status: "CANCELLED";
        jobId: string;
        finishedAt: Date;
    }
    | {
        status: "CANCELLATION_REQUESTED";
        jobId: string;
        requestedAt: Date;
    }
    | {
        status: "ALREADY_CANCELLED";
        jobId: string;
        finishedAt: Date | null;
    }
    | {
        status: "NOT_CANCELLABLE";
        jobId: string;
        currentStatus: string;
    };
