
import { randomUUID } from "node:crypto";
import {
    afterAll,
    beforeAll,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";
import request from "supertest";

import app from "../../src/app.js";
import { prisma } from "../../src/config/database.js";
import redis from "../../src/config/redis.js";
import { JobStatus } from "../../src/generated/prisma/enums.js";
import { tokenService } from "../../src/modules/auth/token.service.js";
import {
    cleanupTestDatabase,
    createTestEmail,
} from "../helpers/test-db.js";

const JOB_API_TEST_PREFIX = "integration-job-api-";

jest.setTimeout(30_000);

describe("Job Cancellation API Integration Tests", () => {
    let ownerId: string;
    let ownerAccessToken: string;
    let otherUserAccessToken: string;

    beforeAll(async () => {
        if (process.env.NODE_ENV !== "test") {
            throw new Error("Integration tests must use NODE_ENV=test");
        }

        await prisma.$connect();
        await cleanupTestDatabase(JOB_API_TEST_PREFIX);

        const owner = await prisma.user.create({
            data: {
                name: "Job API Owner",
                email: createTestEmail(JOB_API_TEST_PREFIX),
                passwordHash: "integration-test-password-hash",
            },
        });

        const otherUser = await prisma.user.create({
            data: {
                name: "Job API Other User",
                email: createTestEmail(JOB_API_TEST_PREFIX),
                passwordHash: "integration-test-password-hash",
            },
        });

        await prisma.workspace.createMany({
            data: [
                {
                    ownerId: owner.id,
                    name: "Personal",
                },
                {
                    ownerId: otherUser.id,
                    name: "Personal",
                },
            ],
        });

        ownerId = owner.id;

        ownerAccessToken = tokenService.generateAccessToken(
            owner.id,
            owner.role,
            owner.tokenVersion,
        );

        otherUserAccessToken = tokenService.generateAccessToken(
            otherUser.id,
            otherUser.role,
            otherUser.tokenVersion,
        );
    }, 30_000);

    afterAll(async () => {
        try {
            await cleanupTestDatabase(JOB_API_TEST_PREFIX);
        } finally {
            try {
                await prisma.$disconnect();
            } finally {
                await redis.quit();
            }
        }
    }, 30_000);

    const createJob = (
        userId: string,
        status: JobStatus,
    ) => {
        return prisma.job.create({
            data: {
                userId,
                type: "TEST_JOB",
                payload: {
                    message: "Job API integration test",
                },
                status,
                maxAttempts: 3,
                queueGeneration: 1,
                ...(status === JobStatus.PROCESSING
                    ? {
                        lockedBy: `worker-${randomUUID()}`,
                        lockedUntil: new Date(Date.now() + 60_000),
                        executionGeneration: 1,
                    }
                    : {}),
                ...(status === JobStatus.CANCELLED
                    ? {
                        cancelRequestedAt: new Date(),
                        finishedAt: new Date(),
                    }
                    : {}),
            },
        });
    };

    describe("Authentication and validation", () => {
        it("should reject an unauthenticated cancellation request", async () => {
            const response = await request(app)
                .post(`/api/v1/jobs/${randomUUID()}/cancel`);

            expect(response.status).toBe(401);
            expect(response.body.success).toBe(false);
        });

        it("should reject an invalid job ID", async () => {
            const response = await request(app)
                .post("/api/v1/jobs/not-a-valid-uuid/cancel")
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(400);
            expect(response.body.success).toBe(false);
        });

        it("should return 404 when the job does not exist", async () => {
            const response = await request(app)
                .post(`/api/v1/jobs/${randomUUID()}/cancel`)
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(404);
            expect(response.body.success).toBe(false);
        });

        it("should not allow another user to cancel the owner's job", async () => {
            const job = await createJob(ownerId, JobStatus.PENDING);

            const response = await request(app)
                .post(`/api/v1/jobs/${job.id}/cancel`)
                .set("Authorization", `Bearer ${otherUserAccessToken}`);

            expect(response.status).toBe(404);
            expect(response.body.success).toBe(false);

            const unchangedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(unchangedJob.status).toBe(JobStatus.PENDING);
            expect(unchangedJob.cancelRequestedAt).toBeNull();
        });
    });

    describe("POST /api/v1/jobs/:jobId/cancel", () => {
        it("should immediately cancel a pending job", async () => {
            const job = await createJob(ownerId, JobStatus.PENDING);

            const response = await request(app)
                .post(`/api/v1/jobs/${job.id}/cancel`)
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(200);
            expect(response.body).toMatchObject({
                success: true,
                data: {
                    jobId: job.id,
                    status: "CANCELLED",
                },
            });

            expect(response.body.data.finishedAt).toBeDefined();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.CANCELLED);
            expect(updatedJob.cancelRequestedAt).not.toBeNull();
            expect(updatedJob.finishedAt).not.toBeNull();
            expect(updatedJob.lockedBy).toBeNull();
            expect(updatedJob.lockedUntil).toBeNull();

            const logs = await prisma.jobLog.findMany({
                where: {
                    jobId: job.id,
                    event: "JOB_CANCELLED",
                },
            });

            expect(logs).toHaveLength(1);
        });

        it("should request cancellation for a processing job", async () => {
            const job = await createJob(ownerId, JobStatus.PROCESSING);

            const response = await request(app)
                .post(`/api/v1/jobs/${job.id}/cancel`)
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(202);
            expect(response.body).toMatchObject({
                success: true,
                data: {
                    jobId: job.id,
                    status: "CANCELLATION_REQUESTED",
                },
            });

            expect(response.body.data.requestedAt).toBeDefined();

            const updatedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(updatedJob.status).toBe(JobStatus.PROCESSING);
            expect(updatedJob.cancelRequestedAt).not.toBeNull();
            expect(updatedJob.finishedAt).toBeNull();
            expect(updatedJob.lockedBy).not.toBeNull();

            const logs = await prisma.jobLog.findMany({
                where: {
                    jobId: job.id,
                    event: "JOB_CANCELLATION_REQUESTED",
                },
            });

            expect(logs).toHaveLength(1);
        });

        it("should return an idempotent response for an already cancelled job", async () => {
            const job = await createJob(ownerId, JobStatus.CANCELLED);

            const response = await request(app)
                .post(`/api/v1/jobs/${job.id}/cancel`)
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(200);
            expect(response.body).toMatchObject({
                success: true,
                data: {
                    jobId: job.id,
                    status: "CANCELLED",
                },
            });
        });

        it("should reject cancellation of a completed job", async () => {
            const job = await createJob(ownerId, JobStatus.COMPLETED);

            const response = await request(app)
                .post(`/api/v1/jobs/${job.id}/cancel`)
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(409);
            expect(response.body.success).toBe(false);

            const unchangedJob = await prisma.job.findUniqueOrThrow({
                where: { id: job.id },
            });

            expect(unchangedJob.status).toBe(JobStatus.COMPLETED);
        });
    });
});
