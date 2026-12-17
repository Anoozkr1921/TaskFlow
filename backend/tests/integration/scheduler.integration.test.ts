
import { describe, expect, it, beforeAll, afterAll } from "@jest/globals";

import { JobStatus } from "../../src/generated/prisma/enums.js";
import { prisma } from "../../src/config/database.js";
import { schedulerRepository } from "../../src/modules/scheduler/scheduler.repository.js";

import {
    cleanupTestDatabase,
    createTestEmail,
} from "../helpers/test-db.js";

const TEST_EMAIL_PREFIX = "integration-scheduler-";

describe("Scheduler Repository Integration Tests", () => {
    let userId: string;

    beforeAll(async () => {
        await cleanupTestDatabase(TEST_EMAIL_PREFIX);

        const user = await prisma.user.create({
            data: {
                name: "Scheduler Test User",
                email: createTestEmail(TEST_EMAIL_PREFIX),
                passwordHash: "test-password-hash",
            },
        });

        userId = user.id;
    }, 30_000);

    afterAll(async () => {
        try {
            await cleanupTestDatabase(TEST_EMAIL_PREFIX);
        } finally {
            await prisma.$disconnect();
        }
    }, 30_000);

    describe("scheduleDueJobs()", () => {
        it("should queue a due scheduled job and create an outbox event", async () => {
            const job = await prisma.job.create({
                data: {
                    userId,
                    type: "TEST_JOB",
                    queueName: "default",
                    payload: {
                        message: "Hello TaskFlow",
                    },
                    status: JobStatus.SCHEDULED,
                    scheduledAt: new Date(Date.now() - 60_000),
                },
            });

            const result = await schedulerRepository.scheduleDueJobs(10);

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            const outboxEvent = await prisma.outboxEvent.findUnique({
                where: {
                    dedupeKey: `job:${job.id}:queue:1`,
                },
            });

            expect(result.processedCount).toBe(1);
            expect(result.jobIds).toContain(job.id);

            expect(updatedJob.status).toBe(JobStatus.QUEUED);
            expect(updatedJob.queueGeneration).toBe(1);

            expect(outboxEvent).not.toBeNull();
            expect(outboxEvent?.jobId).toBe(job.id);
            expect(outboxEvent?.eventType).toBe("JOB_QUEUED");
        }, 30_000);

        it("should not queue a job whose scheduled time is in the future", async () => {
            const job = await prisma.job.create({
                data: {
                    userId,
                    type: "FUTURE_TEST_JOB",
                    queueName: "default",
                    payload: {
                        message: "This job is not due yet",
                    },
                    status: JobStatus.SCHEDULED,
                    scheduledAt: new Date(Date.now() + 60_000),
                },
            });

            const result = await schedulerRepository.scheduleDueJobs(10);

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            const outboxEvents = await prisma.outboxEvent.count({
                where: { jobId: job.id },
            });

            expect(result.jobIds).not.toContain(job.id);
            expect(updatedJob.status).toBe(JobStatus.SCHEDULED);
            expect(updatedJob.queueGeneration).toBe(0);
            expect(outboxEvents).toBe(0);
        }, 30_000);

        it("should process no more jobs than the specified batch size", async () => {
            const jobs = await prisma.job.createManyAndReturn({
                data: Array.from({ length: 3 }, (_, index) => ({
                    userId,
                    type: "BATCH_TEST_JOB",
                    queueName: "default",
                    payload: { index },
                    status: JobStatus.SCHEDULED,
                    scheduledAt: new Date(Date.now() - 60_000),
                })),
            });

            const result = await schedulerRepository.scheduleDueJobs(2);

            const queuedJobs = await prisma.job.count({
                where: {
                    id: { in: jobs.map((job) => job.id) },
                    status: JobStatus.QUEUED,
                },
            });

            const remainingScheduledJobs = await prisma.job.count({
                where: {
                    id: { in: jobs.map((job) => job.id) },
                    status: JobStatus.SCHEDULED,
                },
            });

            expect(result.processedCount).toBe(2);
            expect(queuedJobs).toBe(2);
            expect(remainingScheduledJobs).toBe(1);
        }, 30_000);

        it("should safely process jobs across concurrent scheduler instances", async () => {
            // Move leftover due jobs from earlier tests out of the scheduler's selection.
            await prisma.job.updateMany({
                where: {
                    userId,
                    status: JobStatus.SCHEDULED,
                    scheduledAt: {
                        lte: new Date(),
                    },
                },
                data: {
                    scheduledAt: new Date(Date.now() + 60_000),
                },
            });

            const jobs = await prisma.job.createManyAndReturn({
                data: Array.from({ length: 4 }, (_, index) => ({
                    userId,
                    type: "CONCURRENT_SCHEDULER_TEST",
                    queueName: "default",
                    payload: { index },
                    status: JobStatus.SCHEDULED,
                    scheduledAt: new Date(Date.now() - 60_000),
                })),
            });

            const [firstResult, secondResult] = await Promise.all([
                schedulerRepository.scheduleDueJobs(2),
                schedulerRepository.scheduleDueJobs(2),
            ]);

            const processedIds = [
                ...firstResult.jobIds,
                ...secondResult.jobIds,
            ];

            const uniqueProcessedIds = new Set(processedIds);

            expect(firstResult.processedCount + secondResult.processedCount).toBe(4);
            expect(uniqueProcessedIds.size).toBe(4);

            const updatedJobs = await prisma.job.findMany({
                where: {
                    id: { in: jobs.map((job) => job.id) },
                },
            });

            for (const job of updatedJobs) {
                expect(job.status).toBe(JobStatus.QUEUED);
                expect(job.queueGeneration).toBe(1);
            }

            const outboxEvents = await prisma.outboxEvent.findMany({
                where: {
                    jobId: { in: jobs.map((job) => job.id) },
                },
            });

            expect(outboxEvents).toHaveLength(4);
        }, 30_000);

        it("should roll back the job update if outbox event creation fails", async () => {
            const job = await prisma.job.create({
                data: {
                    userId,
                    type: "ATOMICITY_TEST_JOB",
                    queueName: "default",
                    payload: {
                        message: "Test transaction rollback",
                    },
                    status: JobStatus.SCHEDULED,
                    scheduledAt: new Date(Date.now() - 60_000),
                },
            });

            await prisma.$executeRaw`
                CREATE OR REPLACE FUNCTION reject_scheduler_outbox_event()
                RETURNS TRIGGER AS $$
                BEGIN
                    RAISE EXCEPTION 'Simulated outbox insertion failure';
                END;
                $$ LANGUAGE plpgsql;
            `;

            await prisma.$executeRaw`
                CREATE TRIGGER reject_scheduler_outbox_insert
                BEFORE INSERT ON outbox_events
                FOR EACH ROW
                EXECUTE FUNCTION reject_scheduler_outbox_event();
            `;

            try {
                await expect(
                    schedulerRepository.scheduleDueJobs(10),
                ).rejects.toThrow();

                const updatedJob = await prisma.job.findUniqueOrThrow({
                    where: { id: job.id },
                });

                const outboxEvents = await prisma.outboxEvent.count({
                    where: { jobId: job.id },
                });

                expect(updatedJob.status).toBe(JobStatus.SCHEDULED);
                expect(updatedJob.queueGeneration).toBe(0);
                expect(outboxEvents).toBe(0);
            } finally {
                await prisma.$executeRaw`
                    DROP TRIGGER IF EXISTS reject_scheduler_outbox_insert
                    ON outbox_events;
                `;

                await prisma.$executeRaw`
                    DROP FUNCTION IF EXISTS reject_scheduler_outbox_event();
                `;
            }
        }, 30_000);
    });

    describe("scheduleDueRetries()", () => {
        it("should queue a due retry job and create a retry outbox event", async () => {
            const job = await prisma.job.create({
                data: {
                    userId,
                    type: "RETRY_TEST_JOB",
                    queueName: "default",
                    payload: {
                        message: "Retry this job",
                    },
                    status: JobStatus.RETRYING,
                    attempts: 1,
                    maxAttempts: 3,
                    queueGeneration: 1,
                    nextRunAt: new Date(Date.now() - 60_000),
                },
            });

            const result = await schedulerRepository.scheduleDueRetries(10);

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            const outboxEvent = await prisma.outboxEvent.findUnique({
                where: {
                    dedupeKey: `job:${job.id}:queue:2`,
                },
            });

            expect(result.processedCount).toBe(1);
            expect(result.jobIds).toContain(job.id);

            expect(updatedJob.status).toBe(JobStatus.QUEUED);
            expect(updatedJob.queueGeneration).toBe(2);
            expect(updatedJob.attempts).toBe(1);

            expect(outboxEvent).not.toBeNull();
            expect(outboxEvent?.jobId).toBe(job.id);
            expect(outboxEvent?.eventType).toBe("JOB_RETRY_QUEUED");
            expect(outboxEvent?.payload).toMatchObject({
                jobId: job.id,
                type: "RETRY_TEST_JOB",
                queueName: "default",
                queueGeneration: 2,
            });
        }, 30_000);

        it("should not queue a retry job whose next run time is in the future", async () => {
            const job = await prisma.job.create({
                data: {
                    userId,
                    type: "FUTURE_RETRY_TEST_JOB",
                    queueName: "default",
                    payload: {
                        message: "Not ready for retry",
                    },
                    status: JobStatus.RETRYING,
                    attempts: 1,
                    maxAttempts: 3,
                    queueGeneration: 1,
                    nextRunAt: new Date(Date.now() + 60_000),
                },
            });

            const result = await schedulerRepository.scheduleDueRetries(10);

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            const outboxEvents = await prisma.outboxEvent.count({
                where: { jobId: job.id },
            });

            expect(result.jobIds).not.toContain(job.id);
            expect(updatedJob.status).toBe(JobStatus.RETRYING);
            expect(updatedJob.queueGeneration).toBe(1);
            expect(updatedJob.attempts).toBe(1);
            expect(outboxEvents).toBe(0);
        }, 30_000);

        it("should process no more retry jobs than the specified batch size", async () => {
            const jobs = await prisma.job.createManyAndReturn({
                data: Array.from({ length: 3 }, (_, index) => ({
                    userId,
                    type: "RETRY_BATCH_TEST_JOB",
                    queueName: "default",
                    payload: { index },
                    status: JobStatus.RETRYING,
                    attempts: 1,
                    maxAttempts: 3,
                    queueGeneration: 1,
                    nextRunAt: new Date(Date.now() - 60_000),
                })),
            });

            const result = await schedulerRepository.scheduleDueRetries(2);

            const queuedJobs = await prisma.job.count({
                where: {
                    id: { in: jobs.map((job) => job.id) },
                    status: JobStatus.QUEUED,
                },
            });

            const remainingRetryJobs = await prisma.job.count({
                where: {
                    id: { in: jobs.map((job) => job.id) },
                    status: JobStatus.RETRYING,
                },
            });

            expect(result.processedCount).toBe(2);
            expect(queuedJobs).toBe(2);
            expect(remainingRetryJobs).toBe(1);
        }, 30_000);

        it("should safely process retry jobs across concurrent scheduler instances", async () => {
            // Move leftover due retry jobs from earlier tests out of the scheduler's selection.
            await prisma.job.updateMany({
                where: {
                    userId,
                    status: JobStatus.RETRYING,
                    nextRunAt: {
                        lte: new Date(),
                    },
                },
                data: {
                    nextRunAt: new Date(Date.now() + 60_000),
                },
            });

            const jobs = await prisma.job.createManyAndReturn({
                data: Array.from({ length: 4 }, (_, index) => ({
                    userId,
                    type: "CONCURRENT_RETRY_TEST",
                    queueName: "default",
                    payload: { index },
                    status: JobStatus.RETRYING,
                    attempts: 1,
                    maxAttempts: 3,
                    queueGeneration: 1,
                    nextRunAt: new Date(Date.now() - 60_000),
                })),
            });

            const [firstResult, secondResult] = await Promise.all([
                schedulerRepository.scheduleDueRetries(2),
                schedulerRepository.scheduleDueRetries(2),
            ]);

            const processedIds = [
                ...firstResult.jobIds,
                ...secondResult.jobIds,
            ];

            const uniqueProcessedIds = new Set(processedIds);

            expect(firstResult.processedCount + secondResult.processedCount).toBe(4);
            expect(uniqueProcessedIds.size).toBe(4);

            const updatedJobs = await prisma.job.findMany({
                where: {
                    id: { in: jobs.map((job) => job.id) },
                },
            });

            for (const job of updatedJobs) {
                expect(job.status).toBe(JobStatus.QUEUED);
                expect(job.queueGeneration).toBe(2);
                expect(job.attempts).toBe(1);
            }

            const outboxEvents = await prisma.outboxEvent.findMany({
                where: {
                    jobId: { in: jobs.map((job) => job.id) },
                },
            });

            expect(outboxEvents).toHaveLength(4);
        }, 30_000);

        it("should roll back the retry job update if outbox event creation fails", async () => {
            // Ensure this test only has its own due retry job to process.
            await prisma.job.updateMany({
                where: {
                    userId,
                    status: JobStatus.RETRYING,
                    nextRunAt: {
                        lte: new Date(),
                    },
                },
                data: {
                    nextRunAt: new Date(Date.now() + 60_000),
                },
            });

            const job = await prisma.job.create({
                data: {
                    userId,
                    type: "RETRY_ATOMICITY_TEST_JOB",
                    queueName: "default",
                    payload: {
                        message: "Test retry transaction rollback",
                    },
                    status: JobStatus.RETRYING,
                    attempts: 1,
                    maxAttempts: 3,
                    queueGeneration: 1,
                    nextRunAt: new Date(Date.now() - 60_000),
                },
            });

            await prisma.$executeRaw`
                CREATE OR REPLACE FUNCTION reject_scheduler_outbox_event()
                RETURNS TRIGGER AS $$
                BEGIN
                    RAISE EXCEPTION 'Simulated outbox insertion failure';
                END;
                $$ LANGUAGE plpgsql;
            `;

            await prisma.$executeRaw`
                CREATE TRIGGER reject_scheduler_outbox_insert
                BEFORE INSERT ON outbox_events
                FOR EACH ROW
                EXECUTE FUNCTION reject_scheduler_outbox_event();
            `;

            try {
                await expect(
                    schedulerRepository.scheduleDueRetries(10),
                ).rejects.toThrow();

                const updatedJob = await prisma.job.findUniqueOrThrow({
                    where: { id: job.id },
                });

                const outboxEvents = await prisma.outboxEvent.count({
                    where: { jobId: job.id },
                });

                expect(updatedJob.status).toBe(JobStatus.RETRYING);
                expect(updatedJob.queueGeneration).toBe(1);
                expect(updatedJob.attempts).toBe(1);
                expect(outboxEvents).toBe(0);
            } finally {
                await prisma.$executeRaw`
                    DROP TRIGGER IF EXISTS reject_scheduler_outbox_insert
                    ON outbox_events;
                `;

                await prisma.$executeRaw`
                    DROP FUNCTION IF EXISTS reject_scheduler_outbox_event();
                `;
            }
        }, 30_000);

        it("should not increment attempts when scheduling a retry", async () => {
            const job = await prisma.job.create({
                data: {
                    userId,
                    type: "RETRY_ATTEMPTS_TEST_JOB",
                    queueName: "default",
                    payload: {
                        message: "Attempts should remain unchanged",
                    },
                    status: JobStatus.RETRYING,
                    attempts: 2,
                    maxAttempts: 3,
                    queueGeneration: 4,
                    nextRunAt: new Date(Date.now() - 60_000),
                },
            });

            const result = await schedulerRepository.scheduleDueRetries(10);

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(result.jobIds).toContain(job.id);
            expect(updatedJob.status).toBe(JobStatus.QUEUED);
            expect(updatedJob.attempts).toBe(2);
            expect(updatedJob.queueGeneration).toBe(5);
        }, 30_000);

        it("should reject invalid batch sizes", async () => {
            await expect(
                schedulerRepository.scheduleDueRetries(0),
            ).rejects.toThrow("Batch size must be a positive integer");

            await expect(
                schedulerRepository.scheduleDueRetries(-1),
            ).rejects.toThrow("Batch size must be a positive integer");

            await expect(
                schedulerRepository.scheduleDueRetries(1.5),
            ).rejects.toThrow("Batch size must be a positive integer");
        });
    });

});
