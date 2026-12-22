
import { describe, expect, it, jest } from "@jest/globals";

import type { JobHandler } from "../../src/modules/worker/worker.types.js";
import type { StartedJob } from "../../src/modules/jobs/job.types.js";

import { executeJobHandler } from "../../src/modules/worker/worker.executor.js";
import { PermanentJobError } from "../../src/modules/worker/worker.errors.js";
import { workerRegistry } from "../../src/modules/worker/worker.registry.js";

const createStartedJob = (
    overrides: Partial<StartedJob> = {},
): StartedJob => ({
    jobId: "550e8400-e29b-41d4-a716-446655440000",
    workerId: "worker-test-1",
    executionGeneration: 1,
    type: "TEST_EXECUTOR_JOB",
    queueName: "default",
    payload: {
        message: "Hello TaskFlow",
    },
    attempts: 1,
    maxAttempts: 3,
    leaseExpiresAt: new Date(Date.now() + 30_000),
    startedAt: new Date(),
    lastAttemptAt: new Date(),
    ...overrides,
});

describe("Worker Executor", () => {
    it("should execute a registered handler and return its result", async () => {
        const handler = jest.fn<JobHandler>(
            async (payload) => ({
                success: true,
                received: payload,
            }),
        );

        workerRegistry.registerHandler(
            "TEST_EXECUTOR_JOB",
            handler,
        );

        const job = createStartedJob();
        const controller = new AbortController();

        const result = await executeJobHandler(
            job,
            controller.signal,
        );

        expect(result).toEqual({
            success: true,
            received: {
                message: "Hello TaskFlow",
            },
        });

        expect(handler).toHaveBeenCalledTimes(1);

        const [receivedPayload, receivedContext] =
            handler.mock.calls[0]!;

        expect(receivedPayload).toEqual(job.payload);

        expect(receivedContext).toMatchObject({
            jobId: job.jobId,
            workerId: job.workerId,
            executionGeneration: job.executionGeneration,
            attempt: job.attempts,
            signal: controller.signal,
        });
    });

    it("should reject an unregistered handler", async () => {
        const job = createStartedJob({
            type: "UNKNOWN_EXECUTOR_JOB",
        });

        await expect(
            executeJobHandler(
                job,
                new AbortController().signal,
            ),
        ).rejects.toBeInstanceOf(PermanentJobError);
    });

    it("should reject an invalid database payload without executing the handler", async () => {
        const handler = jest.fn<JobHandler>(
            async () => ({ success: true }),
        );

        workerRegistry.registerHandler(
            "INVALID_PAYLOAD_EXECUTOR_JOB",
            handler,
        );

        const job = createStartedJob({
            type: "INVALID_PAYLOAD_EXECUTOR_JOB",
            payload: undefined,
        });

        await expect(
            executeJobHandler(
                job,
                new AbortController().signal,
            ),
        ).rejects.toBeInstanceOf(PermanentJobError);

        expect(handler).not.toHaveBeenCalled();
    });

    it("should reject an invalid handler result", async () => {
        workerRegistry.registerHandler(
            "INVALID_RESULT_EXECUTOR_JOB",
            async () => undefined as never,
        );

        const job = createStartedJob({
            type: "INVALID_RESULT_EXECUTOR_JOB",
        });

        await expect(
            executeJobHandler(
                job,
                new AbortController().signal,
            ),
        ).rejects.toBeInstanceOf(PermanentJobError);
    });

    it("should not execute a handler if the signal is already aborted", async () => {
        const handler = jest.fn<JobHandler>(
            async () => ({ success: true }),
        );

        workerRegistry.registerHandler(
            "PRE_ABORTED_EXECUTOR_JOB",
            handler,
        );

        const controller = new AbortController();
        const abortError = new Error("Execution aborted");

        controller.abort(abortError);

        const job = createStartedJob({
            type: "PRE_ABORTED_EXECUTOR_JOB",
        });

        await expect(
            executeJobHandler(job, controller.signal),
        ).rejects.toBe(abortError);

        expect(handler).not.toHaveBeenCalled();
    });

    it("should reject a successful handler result if execution was aborted during execution", async () => {
        const controller = new AbortController();
        const abortError = new Error("Execution aborted during handler");

        const handler = jest.fn<JobHandler>(
            async () => {
                controller.abort(abortError);

                // Simulate a handler that ignores cancellation.
                return { success: true };
            },
        );

        workerRegistry.registerHandler(
            "ABORT_DURING_EXECUTOR_JOB",
            handler,
        );

        const job = createStartedJob({
            type: "ABORT_DURING_EXECUTOR_JOB",
        });

        await expect(
            executeJobHandler(job, controller.signal),
        ).rejects.toBe(abortError);

        expect(handler).toHaveBeenCalledTimes(1);
    });

    it("should propagate handler errors without converting them into permanent errors", async () => {
        const handlerError = new Error("Temporary external service failure");

        workerRegistry.registerHandler(
            "HANDLER_ERROR_EXECUTOR_JOB",
            async () => {
                throw handlerError;
            },
        );

        const job = createStartedJob({
            type: "HANDLER_ERROR_EXECUTOR_JOB",
        });

        await expect(
            executeJobHandler(
                job,
                new AbortController().signal,
            ),
        ).rejects.toBe(handlerError);
    });
});
