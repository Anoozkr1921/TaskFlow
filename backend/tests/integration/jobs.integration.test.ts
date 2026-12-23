
import { randomUUID } from "crypto";
import {
    afterAll,
    beforeAll,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";

import { schedulerRepository } from "../../src/modules/scheduler/scheduler.repository.js";

import { prisma } from "../../src/config/database.js";
import { JobStatus } from "../../src/generated/prisma/enums.js";
import { jobRepository } from "../../src/modules/jobs/job.repository.js";
import {
    cleanupTestDatabase,
    createTestEmail,
} from "../helpers/test-db.js";

jest.setTimeout(30_000);

const JOB_TEST_PREFIX = "integration-jobs-";

describe("Job Repository Integration Tests", () => {
    let userId: string;

    beforeAll(async () => {
        await cleanupTestDatabase(JOB_TEST_PREFIX);

        const user = await prisma.user.create({
            data: {
                name: "Job Integration Test User",
                email: createTestEmail(JOB_TEST_PREFIX),
                passwordHash: "integration-test-password-hash",
            },
        });

        userId = user.id;
    }, 30_000);

    afterAll(async () => {
        try {
            await cleanupTestDatabase(JOB_TEST_PREFIX);
        } finally {
            await prisma.$disconnect();
        }
    }, 30_000);

    const createQueuedJob = async (queueGeneration = 1) => {
        return prisma.job.create({
            data: {
                userId,
                type: "TEST_JOB",
                payload: {
                    message: "Integration test job",
                },
                status: JobStatus.QUEUED,
                maxAttempts: 3,
                queueGeneration,
            },
        });
    };

    const startJobForTest = (
        job: { id: string; queueGeneration: number },
        workerId: string,
    ) => {
        return jobRepository.claimAndStartExecution({
            jobId: job.id,
            workerId,
            queueGeneration: job.queueGeneration,
        });
    };

    describe("claimAndStartExecution()", () => {
        it("should atomically claim and start a queued job", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);

            expect(startedJob).not.toBeNull();

            expect(startedJob).toMatchObject({
                jobId: job.id,
                workerId,
                type: "TEST_JOB",
                queueName: "default",
                attempts: 1,
                maxAttempts: 3,
                executionGeneration: 1,
            });

            expect(startedJob!.startedAt).toBeInstanceOf(Date);
            expect(startedJob!.lastAttemptAt).toBeInstanceOf(Date);

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.attempts).toBe(1);
            expect(updatedJob.lockedBy).toBe(workerId);
            expect(updatedJob.executionGeneration).toBe(1);
            expect(updatedJob.startedAt).not.toBeNull();
            expect(updatedJob.lastAttemptAt).not.toBeNull();

            const logs = await prisma.jobLog.findMany({
                where: {
                    jobId: job.id,
                    event: "JOB_EXECUTION_STARTED",
                },
            });

            expect(logs).toHaveLength(1);
        });

        it("should reject a duplicate claim", async () => {
            const job = await createQueuedJob();

            const firstStart = await startJobForTest(
                job,
                "worker-one",
            );

            const secondStart = await startJobForTest(
                job,
                "worker-two",
            );

            expect(firstStart).not.toBeNull();
            expect(secondStart).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.attempts).toBe(1);
            expect(updatedJob.lockedBy).toBe("worker-one");
        });

        it("should reject a stale queue generation", async () => {
            const job = await createQueuedJob(2);

            const startedJob = await jobRepository.claimAndStartExecution({
                jobId: job.id,
                workerId: "worker-one",
                queueGeneration: 1,
            });

            expect(startedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.QUEUED);
            expect(updatedJob.queueGeneration).toBe(2);
            expect(updatedJob.executionGeneration).toBe(0);
            expect(updatedJob.attempts).toBe(0);
            expect(updatedJob.lockedBy).toBeNull();
        });

        it("should reject execution when maximum attempts are exhausted", async () => {
            const job = await prisma.job.create({
                data: {
                    userId,
                    type: "TEST_JOB",
                    payload: { message: "Exhausted attempts test" },
                    status: JobStatus.QUEUED,
                    maxAttempts: 1,
                    attempts: 1,
                },
            });

            const startedJob = await startJobForTest(
                job,
                "worker-one",
            );

            expect(startedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.QUEUED);
            expect(updatedJob.attempts).toBe(1);
        });

        it("should roll back the claim and execution when logging fails", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            await prisma.$executeRawUnsafe(`
                CREATE OR REPLACE FUNCTION test_reject_execution_start_log()
                RETURNS trigger AS $$
                BEGIN
                    IF NEW.event = 'JOB_EXECUTION_STARTED' THEN
                        RAISE EXCEPTION 'Intentional execution log failure';
                    END IF;

                    RETURN NEW;
                END;
                $$ LANGUAGE plpgsql;
            `);

            await prisma.$executeRawUnsafe(`
                CREATE TRIGGER test_reject_execution_start_log_trigger
                BEFORE INSERT ON job_logs
                FOR EACH ROW
                EXECUTE FUNCTION test_reject_execution_start_log();
            `);

            try {
                await expect(
                    startJobForTest(job, workerId),
                ).rejects.toThrow();
            } finally {
                await prisma.$executeRawUnsafe(`
                    DROP TRIGGER IF EXISTS test_reject_execution_start_log_trigger
                    ON job_logs;
                `);

                await prisma.$executeRawUnsafe(`
                    DROP FUNCTION IF EXISTS test_reject_execution_start_log();
                `);
            }

            const persistedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(persistedJob.status).toBe(JobStatus.QUEUED);
            expect(persistedJob.attempts).toBe(0);
            expect(persistedJob.executionGeneration).toBe(0);
            expect(persistedJob.lockedBy).toBeNull();
            expect(persistedJob.lockedUntil).toBeNull();

            const logs = await prisma.jobLog.count({
                where: {
                    jobId: job.id,
                    event: "JOB_EXECUTION_STARTED",
                },
            });

            expect(logs).toBe(0);
        }, 60_000);
    });

    describe("requestCancellation()", () => {
        it("should immediately cancel jobs that have not started executing", async () => {
            const cancellableStatuses = [
                JobStatus.PENDING,
                JobStatus.SCHEDULED,
                JobStatus.QUEUED,
                JobStatus.RETRYING,
            ];

            for (const status of cancellableStatuses) {
                const job = await prisma.job.create({
                    data: {
                        userId,
                        type: "TEST_JOB",
                        payload: { message: `Cancel ${status} job` },
                        status,
                        maxAttempts: 3,
                        nextRunAt:
                            status === JobStatus.SCHEDULED ||
                                status === JobStatus.RETRYING
                                ? new Date(Date.now() + 60_000)
                                : null,
                    },
                });

                const result = await jobRepository.requestCancellation(
                    job.id,
                    userId,
                );

                expect(result).toMatchObject({
                    status: "CANCELLED",
                    jobId: job.id,
                });

                const updatedJob = await prisma.job.findUniqueOrThrow({
                    where: { id: job.id },
                });

                expect(updatedJob.status).toBe(JobStatus.CANCELLED);
                expect(updatedJob.finishedAt).toBeInstanceOf(Date);
                expect(updatedJob.cancelRequestedAt).not.toBeNull();
                expect(updatedJob.nextRunAt).toBeNull();
                expect(updatedJob.lockedBy).toBeNull();
                expect(updatedJob.lockedUntil).toBeNull();

                const cancellationLogs = await prisma.jobLog.count({
                    where: {
                        jobId: job.id,
                        event: "JOB_CANCELLED",
                    },
                });

                expect(cancellationLogs).toBe(1);
            }
        }, 30_000);

        it("should record a cancellation request without immediately cancelling a processing job", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const result = await jobRepository.requestCancellation(
                job.id,
                userId,
            );

            expect(result).toMatchObject({
                status: "CANCELLATION_REQUESTED",
                jobId: job.id,
            });

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.cancelRequestedAt).toBeInstanceOf(Date);
            expect(updatedJob.finishedAt).toBeNull();
            expect(updatedJob.lockedBy).toBe(workerId);

            const cancellationLogs = await prisma.jobLog.count({
                where: {
                    jobId: job.id,
                    event: "JOB_CANCELLATION_REQUESTED",
                },
            });

            expect(cancellationLogs).toBe(1);
        }, 30_000);

        it("should make repeated cancellation requests idempotent", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            await startJobForTest(job, workerId);

            const firstRequest = await jobRepository.requestCancellation(
                job.id,
                userId,
            );

            const secondRequest = await jobRepository.requestCancellation(
                job.id,
                userId,
            );

            expect(firstRequest).toMatchObject({
                status: "CANCELLATION_REQUESTED",
                jobId: job.id,
            });

            expect(secondRequest).toEqual(firstRequest);

            const logs = await prisma.jobLog.count({
                where: {
                    jobId: job.id,
                    event: "JOB_CANCELLATION_REQUESTED",
                },
            });

            expect(logs).toBe(1);
        }, 30_000);

        it("should reject cancellation by a different user", async () => {
            const job = await createQueuedJob();

            const anotherUser = await prisma.user.create({
                data: {
                    name: "Another Integration User",
                    email: createTestEmail(`${JOB_TEST_PREFIX}other-`),
                    passwordHash: "integration-test-password-hash",
                },
            });

            const result = await jobRepository.requestCancellation(
                job.id,
                anotherUser.id,
            );

            expect(result).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.QUEUED);
            expect(updatedJob.cancelRequestedAt).toBeNull();
        }, 30_000);

        it("should reject cancellation of a terminal job", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            await jobRepository.completeExecution({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
                result: { success: true },
            });

            const result = await jobRepository.requestCancellation(
                job.id,
                userId,
            );

            expect(result).toMatchObject({
                status: "NOT_CANCELLABLE",
                jobId: job.id,
                currentStatus: "COMPLETED",
            });

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.COMPLETED);
        }, 30_000);

        it("should allow the owning worker to finalize a requested cancellation", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            await jobRepository.requestCancellation(job.id, userId);

            const renewal = await jobRepository.renewLease({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
            });

            expect(renewal).toEqual({
                status: "CANCEL_REQUESTED",
            });

            const cancelledJob = await jobRepository.cancelExecution({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
            });

            expect(cancelledJob).toMatchObject({
                jobId: job.id,
                status: "CANCELLED",
            });

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.CANCELLED);
            expect(updatedJob.finishedAt).toBeInstanceOf(Date);
            expect(updatedJob.lockedBy).toBeNull();
            expect(updatedJob.lockedUntil).toBeNull();

            const cancellationLogs = await prisma.jobLog.count({
                where: {
                    jobId: job.id,
                    event: "JOB_CANCELLED",
                },
            });

            expect(cancellationLogs).toBe(1);
        }, 30_000);

        it("should persist CANCELLED instead of COMPLETED when cancellation was requested first", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            await jobRepository.requestCancellation(job.id, userId);

            const result = await jobRepository.completeExecution({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
                result: { success: true },
            });

            expect(result).toMatchObject({
                jobId: job.id,
                status: "CANCELLED",
            });

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.CANCELLED);

            const completionLogs = await prisma.jobLog.count({
                where: {
                    jobId: job.id,
                    event: "JOB_COMPLETED",
                },
            });

            expect(completionLogs).toBe(0);
        }, 30_000);

        it("should persist CANCELLED instead of RETRYING when cancellation was requested first", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            await jobRepository.requestCancellation(job.id, userId);

            const result = await jobRepository.failExecution({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
                retryable: true,
                error: "Temporary network failure",
            });

            expect(result).toMatchObject({
                jobId: job.id,
                status: "CANCELLED",
            });

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.CANCELLED);
            expect(updatedJob.finishedAt).toBeInstanceOf(Date);

            const failureLogs = await prisma.jobLog.count({
                where: {
                    jobId: job.id,
                    event: "JOB_EXECUTION_FAILED",
                },
            });

            expect(failureLogs).toBe(0);
        }, 30_000);
    });

    describe("renewLease()", () => {
        it("should successfully renew a valid worker lease", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const renewedJob = await jobRepository.renewLease({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
            });

            expect(renewedJob).not.toBeNull();

            expect(renewedJob).toMatchObject({
                status: "RENEWED",
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
            });

            if (renewedJob?.status !== "RENEWED") {
                throw new Error("Expected lease renewal to succeed");
            }

            expect(renewedJob.leaseExpiresAt.getTime()).toBeGreaterThan(
                startedJob!.leaseExpiresAt.getTime(),
            );

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.lockedBy).toBe(workerId);
            expect(updatedJob.executionGeneration).toBe(
                startedJob!.executionGeneration,
            );
            expect(updatedJob.lockedUntil!.getTime()).toBe(
                renewedJob.leaseExpiresAt.getTime(),
            );
        });

        it("should reject renewal from a different worker", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const renewedJob = await jobRepository.renewLease({
                jobId: job.id,
                workerId: "worker-two",
                executionGeneration: startedJob!.executionGeneration,
            });

            expect(renewedJob).toBeNull();
        });

        it("should reject renewal with a stale execution generation", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const renewedJob = await jobRepository.renewLease({
                jobId: job.id,
                workerId,
                executionGeneration:
                    startedJob!.executionGeneration + 1,
            });

            expect(renewedJob).toBeNull();
        });

        it("should reject renewal when the lease has expired", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            await prisma.$executeRaw`
                UPDATE jobs
                SET locked_until = clock_timestamp() - INTERVAL '1 second'
                WHERE id = ${job.id}::uuid
            `;

            const renewedJob = await jobRepository.renewLease({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
            });

            expect(renewedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.lockedUntil!.getTime()).toBeLessThan(
                Date.now(),
            );
        });

        it("should reject renewal when the job is not processing", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const renewedJob = await jobRepository.renewLease({
                jobId: job.id,
                workerId,
                executionGeneration: 0,
            });

            expect(renewedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.QUEUED);
        });
    });

    describe("completeExecution()", () => {
        it("should successfully complete a processing job", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const result = {
                message: "Task completed successfully",
                processedItems: 10,
            };

            const completedJob = await jobRepository.completeExecution({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
                result,
            });

            expect(completedJob).not.toBeNull();

            expect(completedJob).toMatchObject({
                jobId: job.id,
                status: "COMPLETED",
            });

            expect(completedJob!.finishedAt).toBeInstanceOf(Date);

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.COMPLETED);
            expect(updatedJob.result).toEqual(result);
            expect(updatedJob.finishedAt).not.toBeNull();
            expect(updatedJob.lockedBy).toBeNull();
            expect(updatedJob.lockedUntil).toBeNull();
            expect(updatedJob.attempts).toBe(1);

            const completionLog = await prisma.jobLog.findFirst({
                where: {
                    jobId: job.id,
                    event: "JOB_COMPLETED",
                },
            });

            expect(completionLog).not.toBeNull();
        }, 30_000);

        it("should reject completion from a different worker", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const completedJob = await jobRepository.completeExecution({
                jobId: job.id,
                workerId: "worker-two",
                executionGeneration: startedJob!.executionGeneration,
                result: { success: true },
            });

            expect(completedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.lockedBy).toBe(workerId);
        }, 30_000);

        it("should reject completion with a stale execution generation", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const completedJob = await jobRepository.completeExecution({
                jobId: job.id,
                workerId,
                executionGeneration:
                    startedJob!.executionGeneration + 1,
                result: { success: true },
            });

            expect(completedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
        }, 30_000);

        it("should reject completion when the lease has expired", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            await prisma.$executeRaw`
                UPDATE jobs
                SET locked_until = clock_timestamp() - INTERVAL '1 second'
                WHERE id = ${job.id}::uuid
            `;

            const completedJob = await jobRepository.completeExecution({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
                result: { success: true },
            });

            expect(completedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.lockedBy).toBe(workerId);
        }, 30_000);

        it("should reject duplicate completion", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const input = {
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
                result: { success: true },
            };

            const firstCompletion =
                await jobRepository.completeExecution(input);

            const secondCompletion =
                await jobRepository.completeExecution(input);

            expect(firstCompletion).not.toBeNull();
            expect(secondCompletion).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.COMPLETED);

            const logs = await prisma.jobLog.findMany({
                where: {
                    jobId: job.id,
                    event: "JOB_COMPLETED",
                },
            });

            expect(logs).toHaveLength(1);
        }, 30_000);

        it("should roll back job completion when completion logging fails", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);

            if (!startedJob) {
                throw new Error("Failed to start test job");
            }

            await prisma.$executeRawUnsafe(`
                CREATE OR REPLACE FUNCTION test_reject_completion_log()
                RETURNS trigger AS $$
                BEGIN
                    IF NEW.event = 'JOB_COMPLETED' THEN
                        RAISE EXCEPTION 'Intentional completion log failure';
                    END IF;

                    RETURN NEW;
                END;
                $$ LANGUAGE plpgsql;
            `);

            await prisma.$executeRawUnsafe(`
                CREATE TRIGGER test_reject_completion_log_trigger
                BEFORE INSERT ON job_logs
                FOR EACH ROW
                EXECUTE FUNCTION test_reject_completion_log();
            `);

            try {
                await expect(
                    jobRepository.completeExecution({
                        jobId: job.id,
                        workerId,
                        executionGeneration: startedJob.executionGeneration,
                        result: { success: true },
                    }),
                ).rejects.toThrow();
            } finally {
                await prisma.$executeRawUnsafe(`
                    DROP TRIGGER IF EXISTS test_reject_completion_log_trigger
                    ON job_logs;
                `);

                await prisma.$executeRawUnsafe(`
                    DROP FUNCTION IF EXISTS test_reject_completion_log();
                `);
            }

            const persistedJob = await prisma.job.findUnique({
                where: { id: job.id },
            });

            const completionLogs = await prisma.jobLog.count({
                where: {
                    jobId: job.id,
                    event: "JOB_COMPLETED",
                },
            });

            expect(persistedJob?.status).toBe(JobStatus.PROCESSING);
            expect(persistedJob?.lockedBy).toBe(workerId);
            expect(persistedJob?.executionGeneration).toBe(
                startedJob.executionGeneration,
            );
            expect(persistedJob?.lockedUntil).not.toBeNull();

            expect(completionLogs).toBe(0);
        }, 30_000);
    });

    describe("failExecution()", () => {
        it("should move a retryable failure to RETRYING when attempts remain", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const failedJob = await jobRepository.failExecution({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
                retryable: true,
                error: "Temporary network failure",
            });

            expect(failedJob).not.toBeNull();

            expect(failedJob).toMatchObject({
                jobId: job.id,
                status: "RETRYING",
                attempts: 1,
                maxAttempts: 3,
                finishedAt: null,
            });

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.RETRYING);
            expect(updatedJob.lastError).toBe("Temporary network failure");
            expect(updatedJob.finishedAt).toBeNull();
            expect(updatedJob.lockedBy).toBeNull();
            expect(updatedJob.lockedUntil).toBeNull();

            const failureLog = await prisma.jobLog.findFirst({
                where: {
                    jobId: job.id,
                    event: "JOB_EXECUTION_FAILED",
                },
            });

            expect(failureLog).not.toBeNull();
        }, 30_000);

        it("should mark a job as FAILED when the error is permanent", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const failedJob = await jobRepository.failExecution({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
                retryable: false,
                error: "Invalid job payload",
            });

            expect(failedJob).not.toBeNull();

            expect(failedJob).toMatchObject({
                jobId: job.id,
                status: "FAILED",
                attempts: 1,
                maxAttempts: 3,
            });

            expect(failedJob!.finishedAt).toBeInstanceOf(Date);

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.FAILED);
            expect(updatedJob.lastError).toBe("Invalid job payload");
            expect(updatedJob.finishedAt).toBeInstanceOf(Date);
            expect(updatedJob.lockedBy).toBeNull();
            expect(updatedJob.lockedUntil).toBeNull();
        }, 30_000);

        it("should move a job to DEAD_LETTER when maximum attempts are exhausted", async () => {
            const job = await prisma.job.create({
                data: {
                    userId,
                    type: "TEST_JOB",
                    payload: { message: "Exhausted attempts test" },
                    status: JobStatus.QUEUED,
                    maxAttempts: 1,
                },
            });

            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const failedJob = await jobRepository.failExecution({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
                retryable: true,
                error: "Temporary service unavailable",
            });

            expect(failedJob).not.toBeNull();

            expect(failedJob).toMatchObject({
                jobId: job.id,
                status: "DEAD_LETTER",
                attempts: 1,
                maxAttempts: 1,
            });

            expect(failedJob!.finishedAt).toBeInstanceOf(Date);

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.DEAD_LETTER);
            expect(updatedJob.lastError).toBe("Temporary service unavailable");
            expect(updatedJob.finishedAt).toBeInstanceOf(Date);
            expect(updatedJob.lockedBy).toBeNull();
            expect(updatedJob.lockedUntil).toBeNull();
        }, 30_000);

        it("should reject failure from a different worker", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const failedJob = await jobRepository.failExecution({
                jobId: job.id,
                workerId: `different-worker-${randomUUID()}`,
                executionGeneration: startedJob!.executionGeneration,
                retryable: true,
                error: "Unauthorized failure attempt",
            });

            expect(failedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.lastError).toBeNull();
            expect(updatedJob.lockedBy).toBe(workerId);

            const failureLog = await prisma.jobLog.findFirst({
                where: {
                    jobId: job.id,
                    event: "JOB_EXECUTION_FAILED",
                },
            });

            expect(failureLog).toBeNull();
        }, 30_000);

        it("should reject failure with a stale execution generation", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const failedJob = await jobRepository.failExecution({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration - 1,
                retryable: true,
                error: "Stale worker failure attempt",
            });

            expect(failedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.lastError).toBeNull();
            expect(updatedJob.executionGeneration).toBe(
                startedJob!.executionGeneration,
            );

            expect(updatedJob.lockedBy).toBe(workerId);
        }, 30_000);

        it("should reject failure when the worker lease has expired", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            await prisma.$executeRaw`
                UPDATE jobs
                SET locked_until = clock_timestamp() - INTERVAL '1 second'
                WHERE id = ${job.id}::uuid
            `;

            const failedJob = await jobRepository.failExecution({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
                retryable: true,
                error: "Failure after lease expiration",
            });

            expect(failedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.lastError).toBeNull();
            expect(updatedJob.lockedBy).toBe(workerId);
            expect(updatedJob.lockedUntil!.getTime()).toBeLessThan(Date.now());
        }, 30_000);

        it("should reject duplicate failure", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            const input = {
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
                retryable: true,
                error: "Temporary network failure",
            };

            const firstFailure = await jobRepository.failExecution(input);

            expect(firstFailure).not.toBeNull();
            expect(firstFailure!.status).toBe("RETRYING");

            const secondFailure = await jobRepository.failExecution(input);

            expect(secondFailure).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.RETRYING);

            const failureLogs = await prisma.jobLog.count({
                where: {
                    jobId: job.id,
                    event: "JOB_EXECUTION_FAILED",
                },
            });

            expect(failureLogs).toBe(1);
        }, 30_000);
    });

    describe("recoverExpiredLeases()", () => {
        it("should recover an expired lease and schedule a retry", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            // Simulate a worker crash by expiring its lease.
            await prisma.$executeRaw`
                UPDATE jobs
                SET locked_until = TIMESTAMPTZ '1900-01-01 00:00:00+00'
                WHERE id = ${job.id}::uuid;
            `;

            const recoveryResult =
                await schedulerRepository.recoverExpiredLeases(1);

            expect(recoveryResult).toMatchObject({
                processedCount: 1,
                retriedCount: 1,
                deadLetteredCount: 0,
                jobIds: [job.id],
            });
            const recoveredJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(recoveredJob.status).toBe(JobStatus.RETRYING);
            expect(recoveredJob.attempts).toBe(1);
            expect(recoveredJob.executionGeneration).toBe(
                startedJob!.executionGeneration + 1,
            );
            expect(recoveredJob.lockedBy).toBeNull();
            expect(recoveredJob.lockedUntil).toBeNull();
            expect(recoveredJob.nextRunAt).toBeInstanceOf(Date);
            expect(recoveredJob.finishedAt).toBeNull();

            // The previous worker must no longer have authority.
            const staleWorkerFailure = await jobRepository.failExecution({
                jobId: job.id,
                workerId,
                executionGeneration: startedJob!.executionGeneration,
                retryable: true,
                error: "Stale worker attempted failure",
            });

            expect(staleWorkerFailure).toBeNull();

            const recoveryLog = await prisma.jobLog.findFirst({
                where: {
                    jobId: job.id,
                    event: "JOB_EXECUTION_LEASE_EXPIRED",
                },
            });

            expect(recoveryLog).not.toBeNull();
        }, 30_000);

        it("should move an expired job to DEAD_LETTER when attempts are exhausted", async () => {
            const job = await prisma.job.create({
                data: {
                    userId,
                    type: "TEST_JOB",
                    payload: { message: "Expired exhausted job" },
                    status: JobStatus.QUEUED,
                    maxAttempts: 1,
                },
            });

            const startedJob = await startJobForTest(
                job,
                `worker-${randomUUID()}`,
            );

            expect(startedJob).not.toBeNull();

            await prisma.$executeRaw`
                UPDATE jobs
                SET locked_until = TIMESTAMPTZ '1900-01-01 00:00:00+00'
                WHERE id = ${job.id}::uuid;
            `;

            const recoveryResult =
                await schedulerRepository.recoverExpiredLeases(1);

            expect(recoveryResult).toMatchObject({
                processedCount: 1,
                retriedCount: 0,
                deadLetteredCount: 1,
                jobIds: [job.id],
            });

            const recoveredJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(recoveredJob.status).toBe(JobStatus.DEAD_LETTER);
            expect(recoveredJob.attempts).toBe(1);
            expect(recoveredJob.executionGeneration).toBe(
                startedJob!.executionGeneration + 1,
            );
            expect(recoveredJob.finishedAt).toBeInstanceOf(Date);
            expect(recoveredJob.nextRunAt).toBeNull();
            expect(recoveredJob.lockedBy).toBeNull();
            expect(recoveredJob.lockedUntil).toBeNull();
        }, 30_000);

        it("should not recover a job whose lease is still valid", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            await prisma.$executeRaw`
                UPDATE jobs
                SET locked_until = clock_timestamp() + INTERVAL '5 minutes'
                WHERE id = ${job.id}::uuid;
            `;
            const recoveryResult =
                await schedulerRepository.recoverExpiredLeases(10);

            expect(recoveryResult.jobIds).not.toContain(job.id);

            const persistedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(persistedJob.status).toBe(JobStatus.PROCESSING);
            expect(persistedJob.lockedBy).toBe(workerId);
            expect(persistedJob.executionGeneration).toBe(
                startedJob!.executionGeneration,
            );
        }, 30_000);

        it("should persist the recovery log with the resulting status", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const startedJob = await startJobForTest(job, workerId);
            expect(startedJob).not.toBeNull();

            await prisma.$executeRaw`
                UPDATE jobs
                SET locked_until = TIMESTAMPTZ '1900-01-01 00:00:00+00'
                WHERE id = ${job.id}::uuid;
            `;

            await schedulerRepository.recoverExpiredLeases(1);

            const recoveryLog = await prisma.jobLog.findFirstOrThrow({
                where: {
                    jobId: job.id,
                    event: "JOB_EXECUTION_LEASE_EXPIRED",
                },
            });

            expect(recoveryLog.metadata).toMatchObject({
                previousWorkerId: workerId,
                previousExecutionGeneration:
                    startedJob!.executionGeneration,
                attempts: 1,
                maxAttempts: 3,
                resultingStatus: "RETRYING",
            });
        }, 30_000);
    });

});
