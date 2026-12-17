
import { randomUUID } from "node:crypto";
import {
    afterAll,
    beforeAll,
    describe,
    expect,
    it,
} from "@jest/globals";

import { prisma } from "../../src/config/database.js";
import { JobStatus } from "../../src/generated/prisma/enums.js";
import { jobRepository } from "../../src/modules/jobs/job.repository.js";
import {
    cleanupTestDatabase,
    createTestEmail,
} from "../helpers/test-db.js";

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

    const createQueuedJob = async () => {
        return prisma.job.create({
            data: {
                userId,
                type: "TEST_JOB",
                payload: {
                    message: "Integration test job",
                },
                status: JobStatus.QUEUED,
                maxAttempts: 3,
            },
        });
    };

    describe("claimJob()", () => {
        it("should atomically claim a queued job", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            expect(claimedJob).toMatchObject({
                jobId: job.id,
                workerId,
                type: "TEST_JOB",
                queueName: "default",
                attempts: 0,
                maxAttempts: 3,
                executionGeneration: 1,
            });

            expect(claimedJob!.leaseExpiresAt.getTime()).toBeGreaterThan(
                Date.now(),
            );

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.lockedBy).toBe(workerId);
            expect(updatedJob.executionGeneration).toBe(1);
            expect(updatedJob.attempts).toBe(0);
            expect(updatedJob.status).toBe(JobStatus.QUEUED);
        });

        it("should not allow a second worker to claim an already claimed job", async () => {
            const job = await createQueuedJob();

            const firstClaim = await jobRepository.claimJob({
                jobId: job.id,
                workerId: "worker-one",
            });

            const secondClaim = await jobRepository.claimJob({
                jobId: job.id,
                workerId: "worker-two",
            });

            expect(firstClaim).not.toBeNull();
            expect(secondClaim).toBeNull();
        });
    });

    describe("startExecution()", () => {
        it("should successfully start a claimed job", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            // Step 1: Claim the job.
            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            // Step 2: Start execution using the claim details.
            const startedJob = await jobRepository.startExecution({
                jobId: claimedJob!.jobId,
                workerId: claimedJob!.workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            expect(startedJob).not.toBeNull();

            expect(startedJob).toMatchObject({
                jobId: job.id,
                workerId,
                attempts: 1,
                maxAttempts: 3,
                executionGeneration: 1,
            });

            expect(startedJob!.startedAt).toBeInstanceOf(Date);
            expect(startedJob!.lastAttemptAt).toBeInstanceOf(Date);

            // Step 3: Verify the persisted database state.
            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.attempts).toBe(1);
            expect(updatedJob.lockedBy).toBe(workerId);
            expect(updatedJob.startedAt).not.toBeNull();
            expect(updatedJob.lastAttemptAt).not.toBeNull();

            // Step 4: Verify the execution-start log.
            const jobLog = await prisma.jobLog.findFirst({
                where: {
                    jobId: job.id,
                    event: "JOB_EXECUTION_STARTED",
                },
            });

            expect(jobLog).not.toBeNull();
        });

        it("should reject execution from a different worker", async () => {
            const job = await createQueuedJob();

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId: "worker-one",
            });

            expect(claimedJob).not.toBeNull();

            const startedJob = await jobRepository.startExecution({
                jobId: job.id,
                workerId: "worker-two",
                executionGeneration: claimedJob!.executionGeneration,
            });

            expect(startedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.QUEUED);
            expect(updatedJob.attempts).toBe(0);

            const logs = await prisma.jobLog.findMany({
                where: {
                    jobId: job.id,
                    event: "JOB_EXECUTION_STARTED",
                },
            });

            expect(logs).toHaveLength(0);
        });

        it("should reject execution with a stale generation", async () => {
            const job = await createQueuedJob();

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId: "worker-one",
            });

            expect(claimedJob).not.toBeNull();

            const startedJob = await jobRepository.startExecution({
                jobId: job.id,
                workerId: "worker-one",
                executionGeneration:
                    claimedJob!.executionGeneration + 1,
            });

            expect(startedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.QUEUED);
            expect(updatedJob.attempts).toBe(0);
        });

        it("should reject a duplicate execution start", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            const firstStart = await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            expect(firstStart).not.toBeNull();

            const secondStart = await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            expect(secondStart).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.attempts).toBe(1);

            const logs = await prisma.jobLog.findMany({
                where: {
                    jobId: job.id,
                    event: "JOB_EXECUTION_STARTED",
                },
            });

            expect(logs).toHaveLength(1);
        }, 30_000);

        it("should reject execution when the lease has expired", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            // Expire the lease using the database clock.
            await prisma.$executeRaw`
                UPDATE jobs
                SET locked_until = clock_timestamp() - INTERVAL '1 second'
                WHERE id = ${job.id}::uuid
            `;

            const startedJob = await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            expect(startedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.QUEUED);
            expect(updatedJob.attempts).toBe(0);

            const logs = await prisma.jobLog.findMany({
                where: {
                    jobId: job.id,
                    event: "JOB_EXECUTION_STARTED",
                },
            });

            expect(logs).toHaveLength(0);
        });
    });

    describe("renewLease()", () => {
        it("should successfully renew a valid worker lease", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            // Claim the job.
            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            // Start execution.
            const startedJob = await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            expect(startedJob).not.toBeNull();

            // Renew the lease.
            const renewedJob = await jobRepository.renewLease({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            expect(renewedJob).not.toBeNull();

            expect(renewedJob).toMatchObject({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            // Verify the new lease expiry.
            expect(renewedJob!.leaseExpiresAt.getTime()).toBeGreaterThan(
                claimedJob!.leaseExpiresAt.getTime(),
            );

            // Verify persisted state.
            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.lockedBy).toBe(workerId);
            expect(updatedJob.executionGeneration).toBe(
                claimedJob!.executionGeneration,
            );
            expect(updatedJob.lockedUntil!.getTime()).toBe(
                renewedJob!.leaseExpiresAt.getTime(),
            );
        });

        it("should reject renewal from a different worker", async () => {
            const job = await createQueuedJob();

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId: "worker-one",
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId: "worker-one",
                executionGeneration: claimedJob!.executionGeneration,
            });

            const renewedJob = await jobRepository.renewLease({
                jobId: job.id,
                workerId: "worker-two",
                executionGeneration: claimedJob!.executionGeneration,
            });

            expect(renewedJob).toBeNull();
        });

        it("should reject renewal with a stale execution generation", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            const renewedJob = await jobRepository.renewLease({
                jobId: job.id,
                workerId,
                executionGeneration:
                    claimedJob!.executionGeneration + 1,
            });
            expect(renewedJob).toBeNull();
        });

        it("should reject renewal when the lease has expired", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            // Expire the lease using PostgreSQL's clock.
            await prisma.$executeRaw`
                UPDATE jobs
                SET locked_until = clock_timestamp() - INTERVAL '1 second'
                WHERE id = ${job.id}::uuid
            `;

            const renewedJob = await jobRepository.renewLease({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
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

            // Claim the job, but deliberately do not start execution.
            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            const renewedJob = await jobRepository.renewLease({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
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

            // Step 1: Claim the job.
            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            // Step 2: Start execution.
            const startedJob = await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            expect(startedJob).not.toBeNull();

            // Step 3: Complete execution with a result.
            const result = {
                message: "Task completed successfully",
                processedItems: 10,
            };

            const completedJob = await jobRepository.completeExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
                result,
            });

            expect(completedJob).not.toBeNull();

            expect(completedJob).toMatchObject({
                jobId: job.id,
                status: "COMPLETED",
            });

            expect(completedJob!.finishedAt).toBeInstanceOf(Date);

            // Step 4: Verify persisted job state.
            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.COMPLETED);
            expect(updatedJob.result).toEqual(result);
            expect(updatedJob.finishedAt).not.toBeNull();
            expect(updatedJob.lockedBy).toBeNull();
            expect(updatedJob.lockedUntil).toBeNull();
            expect(updatedJob.attempts).toBe(1);

            // Step 5: Verify completion log.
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

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId: "worker-one",
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId: "worker-one",
                executionGeneration: claimedJob!.executionGeneration,
            });

            const completedJob = await jobRepository.completeExecution({
                jobId: job.id,
                workerId: "worker-two",
                executionGeneration: claimedJob!.executionGeneration,
                result: { success: true },
            });

            expect(completedJob).toBeNull();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.lockedBy).toBe("worker-one");
        }, 30_000);

        it("should reject completion with a stale execution generation", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            const completedJob = await jobRepository.completeExecution({
                jobId: job.id,
                workerId,
                executionGeneration:
                    claimedJob!.executionGeneration + 1,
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

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            await prisma.$executeRaw`
                UPDATE jobs
                SET locked_until = clock_timestamp() - INTERVAL '1 second'
                WHERE id = ${job.id}::uuid
            `;

            const completedJob = await jobRepository.completeExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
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

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            const input = {
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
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

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            if (!claimedJob) {
                throw new Error("Failed to claim test job");
            }

            const startedJob = await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob.executionGeneration,
            });

            if (!startedJob) {
                throw new Error("Failed to start test job");
            }

            // Create a temporary trigger that rejects completion logs.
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
                        executionGeneration: claimedJob.executionGeneration,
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
                claimedJob.executionGeneration,
            );
            expect(persistedJob?.lockedUntil).not.toBeNull();

            expect(completionLogs).toBe(0);
        }, 30_000);
    });

    describe("failExecution()", () => {
        it("should move a retryable failure to RETRYING when attempts remain", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            // Claim the job.
            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            // Start execution. Attempts becomes 1.
            await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            // Report a retryable failure.
            const failedJob = await jobRepository.failExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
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

            // Verify persisted state.
            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.RETRYING);
            expect(updatedJob.lastError).toBe("Temporary network failure");
            expect(updatedJob.finishedAt).toBeNull();
            expect(updatedJob.lockedBy).toBeNull();
            expect(updatedJob.lockedUntil).toBeNull();

            // Verify failure log.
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

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            const failedJob = await jobRepository.failExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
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

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            const failedJob = await jobRepository.failExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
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

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            const failedJob = await jobRepository.failExecution({
                jobId: job.id,
                workerId: `different-worker-${randomUUID()}`,
                executionGeneration: claimedJob!.executionGeneration,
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

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            const failedJob = await jobRepository.failExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration - 1,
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
                claimedJob!.executionGeneration,
            );

            expect(updatedJob.lockedBy).toBe(workerId);
        }, 30_000);
        it("should reject failure when the worker lease has expired", async () => {
            const job = await createQueuedJob();
            const workerId = `worker-${randomUUID()}`;

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            await prisma.$executeRaw`
        UPDATE jobs
        SET locked_until = clock_timestamp() - INTERVAL '1 second'
        WHERE id = ${job.id}::uuid
    `;

            const failedJob = await jobRepository.failExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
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

            const claimedJob = await jobRepository.claimJob({
                jobId: job.id,
                workerId,
            });

            expect(claimedJob).not.toBeNull();

            await jobRepository.startExecution({
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
            });

            const input = {
                jobId: job.id,
                workerId,
                executionGeneration: claimedJob!.executionGeneration,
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
});
