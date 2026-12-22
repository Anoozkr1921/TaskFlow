
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { Job } from "bullmq";

import type { StartedJob } from "../../src/modules/jobs/job.types.js";

const mockClaimAndStartExecution = jest.fn<
    (input: {
        jobId: string;
        workerId: string;
        queueGeneration: number;
    }) => Promise<StartedJob | null>
>();

jest.unstable_mockModule(
    "../../src/modules/jobs/job.repository.js",
    () => ({
        jobRepository: {
            claimAndStartExecution: mockClaimAndStartExecution,
        },
    }),
);

const { prepareJobExecution } = await import(
    "../../src/modules/worker/worker.processor.js"
);

const { jobRepository } = await import(
    "../../src/modules/jobs/job.repository.js"
);

describe("Worker Processor Unit Tests", () => {
    const workerId = "worker-test-1";

    const validPayload = {
        jobId: "550e8400-e29b-41d4-a716-446655440000",
        type: "TEST_JOB",
        queueName: "default",
        payload: {
            message: "Hello TaskFlow",
        },
        queueGeneration: 1,
    };

    const startedJob = {
        jobId: validPayload.jobId,
        workerId,
        executionGeneration: 1,
        type: validPayload.type,
        queueName: validPayload.queueName,
        payload: validPayload.payload,
        attempts: 1,
        maxAttempts: 3,
        leaseExpiresAt: new Date(),
        startedAt: new Date(),
        lastAttemptAt: new Date(),
    } satisfies StartedJob;

    const createBullJob = (data: unknown): Job<unknown> =>
        ({
            data,
            queueName: "default",
        }) as Job<unknown>;

    beforeEach(() => {
        mockClaimAndStartExecution.mockReset();
    });

    it("should validate and atomically claim and start a valid job", async () => {
        mockClaimAndStartExecution.mockResolvedValue(startedJob);

        const result = await prepareJobExecution(
            createBullJob(validPayload),
            workerId,
        );

        expect(result.status).toBe("STARTED");

        if (result.status === "STARTED") {
            expect(result.job).toEqual(startedJob);
        }

        expect(
            jobRepository.claimAndStartExecution,
        ).toHaveBeenCalledTimes(1);

        expect(
            jobRepository.claimAndStartExecution,
        ).toHaveBeenCalledWith({
            jobId: validPayload.jobId,
            workerId,
            queueGeneration: validPayload.queueGeneration,
        });
    });

    it("should reject an invalid payload", async () => {
        const invalidPayload = {
            ...validPayload,
            jobId: "invalid-uuid",
        };

        await expect(
            prepareJobExecution(
                createBullJob(invalidPayload),
                workerId,
            ),
        ).rejects.toThrow("Invalid BullMQ job payload");

        expect(mockClaimAndStartExecution).not.toHaveBeenCalled();
    });

    it("should reject a queue-name mismatch", async () => {
        const bullJob = {
            data: validPayload,
            queueName: "different-queue",
        } as Job<unknown>;

        await expect(
            prepareJobExecution(bullJob, workerId),
        ).rejects.toThrow(
            "BullMQ queue name does not match the job payload",
        );

        expect(mockClaimAndStartExecution).not.toHaveBeenCalled();
    });

    it("should ignore a job when PostgreSQL rejects the atomic claim", async () => {
        mockClaimAndStartExecution.mockResolvedValue(null);

        const result = await prepareJobExecution(
            createBullJob(validPayload),
            workerId,
        );

        expect(result).toEqual({
            status: "IGNORED",
            reason: "CLAIM_REJECTED",
        });

        expect(mockClaimAndStartExecution).toHaveBeenCalledTimes(1);
    });

    it("should propagate PostgreSQL errors", async () => {
        mockClaimAndStartExecution.mockRejectedValue(
            new Error("Database connection failed"),
        );

        await expect(
            prepareJobExecution(
                createBullJob(validPayload),
                workerId,
            ),
        ).rejects.toThrow("Database connection failed");
    });
});
