
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

import type {
    CancelExecutionInput,
    CancelledExecutionResult,
    CompleteExecutionInput,
    CompletedJob,
    FailExecutionInput,
    FailedExecutionResult,
    StartedJob,
    WorkerExecutionContext,
} from "../../src/modules/jobs/job.types.js";

import type { JsonValue } from "../../src/utils/json.util.js";
import type { WorkerLeaseHeartbeat } from "../../src/modules/worker/worker.lease.util.js";

const mockCompleteExecution = jest.fn<
    (
        input: CompleteExecutionInput,
    ) => Promise<CompletedJob | CancelledExecutionResult | null>
>();

const mockFailExecution = jest.fn<
    (
        input: FailExecutionInput,
    ) => Promise<FailedExecutionResult | CancelledExecutionResult | null>
>();

const mockCancelExecution = jest.fn<
    (
        input: CancelExecutionInput,
    ) => Promise<CancelledExecutionResult | null>
>();

const mockExecuteJobHandler = jest.fn<
    (job: StartedJob, signal: AbortSignal) => Promise<JsonValue>
>();

const mockHeartbeatStop = jest.fn<() => Promise<void>>();

const mockHeartbeatGetFailure = jest.fn<() => unknown | null>();

const mockHeartbeatIsCancellationRequested =
    jest.fn<() => boolean>();

const mockStartWorkerLeaseHeartbeat = jest.fn<
    (
        context: WorkerExecutionContext,
        controller: AbortController,
    ) => WorkerLeaseHeartbeat
>();

jest.unstable_mockModule(
    "../../src/modules/jobs/job.repository.js",
    () => ({
        jobRepository: {
            completeExecution: mockCompleteExecution,
            failExecution: mockFailExecution,
            cancelExecution: mockCancelExecution,
        },
    }),
);

jest.unstable_mockModule(
    "../../src/modules/worker/worker.executor.js",
    () => ({
        executeJobHandler: mockExecuteJobHandler,
    }),
);

jest.unstable_mockModule(
    "../../src/modules/worker/worker.lease.util.js",
    () => ({
        startWorkerLeaseHeartbeat: mockStartWorkerLeaseHeartbeat,
    }),
);

const { executeStartedJob } = await import(
    "../../src/modules/worker/worker.service.js"
);

const { PermanentJobError } = await import(
    "../../src/modules/worker/worker.errors.js"
);

const job: StartedJob = {
    jobId: "550e8400-e29b-41d4-a716-446655440000",
    workerId: "worker-test-1",
    executionGeneration: 1,
    type: "TEST_JOB",
    queueName: "default",
    payload: {
        message: "Hello TaskFlow",
    },
    attempts: 1,
    maxAttempts: 3,
    leaseExpiresAt: new Date(Date.now() + 30_000),
    startedAt: new Date(),
    lastAttemptAt: new Date(),
};

describe("Worker Service", () => {
    beforeEach(() => {
        mockCompleteExecution.mockReset();
        mockFailExecution.mockReset();
        mockCancelExecution.mockReset();
        mockExecuteJobHandler.mockReset();

        mockHeartbeatStop.mockReset();
        mockHeartbeatGetFailure.mockReset();
        mockHeartbeatIsCancellationRequested.mockReset();
        mockStartWorkerLeaseHeartbeat.mockReset();

        mockHeartbeatStop.mockResolvedValue(undefined);
        mockHeartbeatGetFailure.mockReturnValue(null);
        mockHeartbeatIsCancellationRequested.mockReturnValue(false);

        mockStartWorkerLeaseHeartbeat.mockImplementation(
            (_context, _controller) => ({
                stop: mockHeartbeatStop,
                getFailure: mockHeartbeatGetFailure,
                isCancellationRequested:
                    mockHeartbeatIsCancellationRequested,
            }),
        );
    });

    it("should execute and persist successful jobs", async () => {
        const controller = new AbortController();

        const result = {
            success: true,
        };

        mockExecuteJobHandler.mockResolvedValue(result);

        mockCompleteExecution.mockResolvedValue({
            jobId: job.jobId,
            status: "COMPLETED",
            finishedAt: new Date(),
        });

        const response = await executeStartedJob(
            job,
            controller.signal,
        );

        expect(response.status).toBe("COMPLETED");

        expect(mockCompleteExecution).toHaveBeenCalledTimes(1);

        const completeInput = mockCompleteExecution.mock.calls[0]![0];

        expect(completeInput.jobId).toBe(job.jobId);
        expect(completeInput.workerId).toBe(job.workerId);
        expect(completeInput.executionGeneration).toBe(
            job.executionGeneration,
        );
        expect(completeInput.result).toEqual(result);

        expect(mockHeartbeatStop).toHaveBeenCalledTimes(1);
        expect(mockFailExecution).not.toHaveBeenCalled();
        expect(mockCancelExecution).not.toHaveBeenCalled();
    });

    it("should persist permanent handler failures", async () => {
        const controller = new AbortController();

        mockExecuteJobHandler.mockRejectedValue(
            new PermanentJobError("Invalid payload"),
        );

        mockFailExecution.mockResolvedValue({
            jobId: job.jobId,
            status: "FAILED",
            attempts: 1,
            maxAttempts: 3,
            finishedAt: new Date(),
            nextRunAt: null,
        });

        const response = await executeStartedJob(
            job,
            controller.signal,
        );

        expect(response.status).toBe("FAILED");

        expect(mockFailExecution).toHaveBeenCalledWith({
            jobId: job.jobId,
            workerId: job.workerId,
            executionGeneration: job.executionGeneration,
            error: "Invalid payload",
            retryable: false,
        });

        expect(mockHeartbeatStop).toHaveBeenCalledTimes(1);
        expect(mockCompleteExecution).not.toHaveBeenCalled();
        expect(mockCancelExecution).not.toHaveBeenCalled();
    });

    it("should persist retryable handler failures", async () => {
        const controller = new AbortController();

        mockExecuteJobHandler.mockRejectedValue(
            new Error("Email provider unavailable"),
        );

        mockFailExecution.mockResolvedValue({
            jobId: job.jobId,
            status: "RETRYING",
            attempts: 1,
            maxAttempts: 3,
            finishedAt: null,
            nextRunAt: new Date(Date.now() + 1_000),
        });

        const response = await executeStartedJob(
            job,
            controller.signal,
        );

        expect(response.status).toBe("FAILED");

        expect(mockFailExecution).toHaveBeenCalledWith({
            jobId: job.jobId,
            workerId: job.workerId,
            executionGeneration: job.executionGeneration,
            error: "Email provider unavailable",
            retryable: true,
        });
    });

    it("should persist cancellation when the heartbeat detects a cancellation request", async () => {
        const controller = new AbortController();

        const cancelledJob: CancelledExecutionResult = {
            jobId: job.jobId,
            status: "CANCELLED",
            finishedAt: new Date(),
        };

        mockStartWorkerLeaseHeartbeat.mockImplementation(
            (_context, heartbeatController) => {
                heartbeatController.abort(
                    new Error("Cancellation requested"),
                );

                return {
                    stop: mockHeartbeatStop,
                    getFailure: mockHeartbeatGetFailure,
                    isCancellationRequested: () => true,
                };
            },
        );

        mockExecuteJobHandler.mockResolvedValue({
            success: true,
        });

        mockCancelExecution.mockResolvedValue(cancelledJob);

        const response = await executeStartedJob(
            job,
            controller.signal,
        );

        expect(response).toEqual({
            status: "CANCELLED",
            job: cancelledJob,
        });

        expect(mockCancelExecution).toHaveBeenCalledWith({
            jobId: job.jobId,
            workerId: job.workerId,
            executionGeneration: job.executionGeneration,
        });

        expect(mockCompleteExecution).not.toHaveBeenCalled();
        expect(mockFailExecution).not.toHaveBeenCalled();
        expect(mockHeartbeatStop).toHaveBeenCalledTimes(1);
    });

    it("should return LEASE_LOST when cancellation cannot be persisted", async () => {
        const controller = new AbortController();

        mockStartWorkerLeaseHeartbeat.mockImplementation(
            (_context, heartbeatController) => {
                heartbeatController.abort(
                    new Error("Cancellation requested"),
                );

                return {
                    stop: mockHeartbeatStop,
                    getFailure: mockHeartbeatGetFailure,
                    isCancellationRequested: () => true,
                };
            },
        );

        mockExecuteJobHandler.mockResolvedValue({
            success: true,
        });

        mockCancelExecution.mockResolvedValue(null);

        const response = await executeStartedJob(
            job,
            controller.signal,
        );

        expect(response.status).toBe("LEASE_LOST");
        expect(mockCancelExecution).toHaveBeenCalledTimes(1);
        expect(mockCompleteExecution).not.toHaveBeenCalled();
        expect(mockFailExecution).not.toHaveBeenCalled();
    });

    it("should recognize cancellation returned by completion finalization", async () => {
        const controller = new AbortController();

        const cancelledJob: CancelledExecutionResult = {
            jobId: job.jobId,
            status: "CANCELLED",
            finishedAt: new Date(),
        };

        mockExecuteJobHandler.mockResolvedValue({
            success: true,
        });

        mockCompleteExecution.mockResolvedValue(cancelledJob);

        const response = await executeStartedJob(
            job,
            controller.signal,
        );

        expect(response).toEqual({
            status: "CANCELLED",
            job: cancelledJob,
        });

        expect(mockCompleteExecution).toHaveBeenCalledTimes(1);
        expect(mockCancelExecution).not.toHaveBeenCalled();
    });

    it("should recognize cancellation returned by failure finalization", async () => {
        const controller = new AbortController();

        const cancelledJob: CancelledExecutionResult = {
            jobId: job.jobId,
            status: "CANCELLED",
            finishedAt: new Date(),
        };

        mockExecuteJobHandler.mockRejectedValue(
            new Error("Email provider unavailable"),
        );

        mockFailExecution.mockResolvedValue(cancelledJob);

        const response = await executeStartedJob(
            job,
            controller.signal,
        );

        expect(response).toEqual({
            status: "CANCELLED",
            job: cancelledJob,
        });

        expect(mockFailExecution).toHaveBeenCalledTimes(1);
        expect(mockCompleteExecution).not.toHaveBeenCalled();
        expect(mockCancelExecution).not.toHaveBeenCalled();
    });

    it("should not persist when the lease is already lost", async () => {
        const controller = new AbortController();

        mockExecuteJobHandler.mockRejectedValue(
            new Error("Handler aborted"),
        );

        controller.abort();

        const response = await executeStartedJob(
            job,
            controller.signal,
        );

        expect(response.status).toBe("LEASE_LOST");
        expect(mockCompleteExecution).not.toHaveBeenCalled();
        expect(mockFailExecution).not.toHaveBeenCalled();
        expect(mockCancelExecution).not.toHaveBeenCalled();
        expect(mockStartWorkerLeaseHeartbeat).not.toHaveBeenCalled();
    });

    it("should propagate completion database errors", async () => {
        const controller = new AbortController();

        mockExecuteJobHandler.mockResolvedValue({
            success: true,
        });

        mockCompleteExecution.mockRejectedValue(
            new Error("Database unavailable"),
        );

        await expect(
            executeStartedJob(job, controller.signal),
        ).rejects.toThrow("Database unavailable");

        expect(mockFailExecution).not.toHaveBeenCalled();
    });

    it("should propagate failure database errors", async () => {
        const controller = new AbortController();

        mockExecuteJobHandler.mockRejectedValue(
            new Error("Email provider unavailable"),
        );

        mockFailExecution.mockRejectedValue(
            new Error("Database unavailable"),
        );

        await expect(
            executeStartedJob(job, controller.signal),
        ).rejects.toThrow("Database unavailable");

        expect(mockCompleteExecution).not.toHaveBeenCalled();
    });

    it("should not persist when the heartbeat reports lease loss", async () => {
        const controller = new AbortController();
        const leaseError = new Error("Worker lease lost");

        mockStartWorkerLeaseHeartbeat.mockImplementation(
            (_context, heartbeatController) => {
                heartbeatController.abort(leaseError);

                return {
                    stop: mockHeartbeatStop,
                    getFailure: () => leaseError,
                    isCancellationRequested: () => false,
                };
            },
        );

        mockExecuteJobHandler.mockRejectedValue(
            new Error("Handler aborted"),
        );

        const response = await executeStartedJob(
            job,
            controller.signal,
        );

        expect(response.status).toBe("LEASE_LOST");
        expect(mockHeartbeatStop).toHaveBeenCalledTimes(1);
        expect(mockCompleteExecution).not.toHaveBeenCalled();
        expect(mockFailExecution).not.toHaveBeenCalled();
        expect(mockCancelExecution).not.toHaveBeenCalled();
    });

    it("should not persist when heartbeat renewal encounters a database error", async () => {
        const controller = new AbortController();
        const databaseError = new Error(
            "Heartbeat database unavailable",
        );

        mockStartWorkerLeaseHeartbeat.mockImplementation(
            (_context, heartbeatController) => {
                heartbeatController.abort(databaseError);

                return {
                    stop: mockHeartbeatStop,
                    getFailure: () => databaseError,
                    isCancellationRequested: () => false,
                };
            },
        );

        mockExecuteJobHandler.mockRejectedValue(
            new Error("Handler aborted"),
        );

        const response = await executeStartedJob(
            job,
            controller.signal,
        );

        expect(response.status).toBe("LEASE_LOST");
        expect(mockHeartbeatStop).toHaveBeenCalledTimes(1);
        expect(mockCompleteExecution).not.toHaveBeenCalled();
        expect(mockFailExecution).not.toHaveBeenCalled();
        expect(mockCancelExecution).not.toHaveBeenCalled();
    });

    it("should not persist when external worker shutdown aborts execution", async () => {
        const controller = new AbortController();

        mockExecuteJobHandler.mockImplementation(
            async (_job, signal) => {
                return new Promise<JsonValue>((_resolve, reject) => {
                    signal.addEventListener(
                        "abort",
                        () => reject(new Error("Handler aborted")),
                        { once: true },
                    );
                });
            },
        );

        const executionPromise = executeStartedJob(
            job,
            controller.signal,
        );

        // Allow the handler to start and register its abort listener.
        await Promise.resolve();

        controller.abort(new Error("Worker shutting down"));

        const response = await executionPromise;

        expect(response.status).toBe("LEASE_LOST");
        expect(mockHeartbeatStop).toHaveBeenCalledTimes(1);
        expect(mockCompleteExecution).not.toHaveBeenCalled();
        expect(mockFailExecution).not.toHaveBeenCalled();
        expect(mockCancelExecution).not.toHaveBeenCalled();
    });
});
