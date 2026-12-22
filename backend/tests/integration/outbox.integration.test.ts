
import {
    describe,
    expect,
    it,
    beforeAll,
    afterAll,
} from "@jest/globals";
import { randomUUID } from "node:crypto";

import {
    JobStatus,
    OutboxStatus,
} from "../../src/generated/prisma/enums.js";

import { prisma } from "../../src/config/database.js";

import {
    cleanupTestDatabase,
    createTestEmail,
} from "../helpers/test-db.js";

import { outboxRepository } from "../../src/modules/outbox/outbox.repository.js";

const TEST_EMAIL_PREFIX = "integration-outbox-";

describe("Outbox Repository Integration Tests", () => {
    let userId: string;

    beforeAll(async () => {
        await cleanupTestDatabase(TEST_EMAIL_PREFIX);

        const user = await prisma.user.create({
            data: {
                name: "Outbox Test User",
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

    it("should claim a pending outbox event", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_CLAIM_TEST",
                queueName: "default",
                payload: {
                    message: "Testing outbox event claiming",
                },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:queue:1`,
                payload: {
                    jobId: job.id,
                    type: job.type,
                    queueName: job.queueName,
                },
                status: OutboxStatus.PENDING,
                availableAt: new Date(Date.now() - 60_000),
            },
        });

        const dispatcherId = "outbox-test-dispatcher-1";

        const claimedEvents = await outboxRepository.claimOutboxEvents({
            dispatcherId,
            batchSize: 50,
        });

        const claimedEvent = claimedEvents.find(
            (item) => item.id === event.id,
        );

        const updatedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: {
                id: event.id,
            },
        });

        expect(claimedEvent).toBeDefined();

        expect(claimedEvent?.lockedBy).toBe(dispatcherId);
        expect(claimedEvent?.attempts).toBe(1);
        expect(claimedEvent?.leaseExpiresAt).toBeInstanceOf(Date);

        expect(updatedEvent.status).toBe(OutboxStatus.PROCESSING);
        expect(updatedEvent.lockedBy).toBe(dispatcherId);
        expect(updatedEvent.attempts).toBe(1);
        expect(updatedEvent.lockedAt).not.toBeNull();
        expect(updatedEvent.lockedUntil).not.toBeNull();
    }, 30_000);
    it("should prevent two dispatchers from claiming the same event", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_CONCURRENT_TEST",
                queueName: "default",
                payload: {
                    message: "Testing concurrent dispatchers",
                },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:concurrent:1`,
                payload: {
                    jobId: job.id,
                    type: job.type,
                    queueName: job.queueName,
                },
                status: OutboxStatus.PENDING,
                availableAt: new Date(Date.now() - 60_000),
            },
        });

        const [firstClaims, secondClaims] = await Promise.all([
            outboxRepository.claimOutboxEvents({
                dispatcherId: "dispatcher-1",
                batchSize: 50,
            }),
            outboxRepository.claimOutboxEvents({
                dispatcherId: "dispatcher-2",
                batchSize: 50,
            }),
        ]);

        const firstClaimed = firstClaims.some(
            (item) => item.id === event.id,
        );

        const secondClaimed = secondClaims.some(
            (item) => item.id === event.id,
        );

        expect(Number(firstClaimed) + Number(secondClaimed)).toBe(1);

        const updatedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(updatedEvent.status).toBe(OutboxStatus.PROCESSING);
        expect(["dispatcher-1", "dispatcher-2"]).toContain(
            updatedEvent.lockedBy,
        );
        expect(updatedEvent.attempts).toBe(1);
    }, 30_000);
    it("should allow another dispatcher to reclaim an event after lease expiry", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_LEASE_RECOVERY_TEST",
                queueName: "default",
                payload: {
                    message: "Testing outbox lease recovery",
                },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:lease-recovery:1`,
                payload: {
                    jobId: job.id,
                    type: job.type,
                    queueName: job.queueName,
                },
                status: OutboxStatus.PENDING,
                availableAt: new Date(Date.now() - 60_000),
            },
        });

        // Dispatcher A claims the event.
        const firstClaims = await outboxRepository.claimOutboxEvents({
            dispatcherId: "dispatcher-lease-a",
            batchSize: 50,
        });

        expect(firstClaims.some((item) => item.id === event.id)).toBe(true);

        // Simulate Dispatcher A crashing and its lease expiring.
        await prisma.outboxEvent.update({
            where: { id: event.id },
            data: {
                lockedUntil: new Date(Date.now() - 60_000),
            },
        });

        // Dispatcher B should now be able to reclaim the event.
        const secondClaims = await outboxRepository.claimOutboxEvents({
            dispatcherId: "dispatcher-lease-b",
            batchSize: 50,
        });

        const reclaimedEvent = secondClaims.find(
            (item) => item.id === event.id,
        );

        expect(reclaimedEvent).toBeDefined();
        expect(reclaimedEvent?.lockedBy).toBe("dispatcher-lease-b");
        expect(reclaimedEvent?.attempts).toBe(2);

        const updatedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(updatedEvent.status).toBe(OutboxStatus.PROCESSING);
        expect(updatedEvent.lockedBy).toBe("dispatcher-lease-b");
        expect(updatedEvent.attempts).toBe(2);
    }, 30_000);
    it("should not claim an event before its availableAt time", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_FUTURE_EVENT_TEST",
                queueName: "default",
                payload: {
                    message: "Testing future event availability",
                },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:future:1`,
                payload: {
                    jobId: job.id,
                    type: job.type,
                    queueName: job.queueName,
                },
                status: OutboxStatus.PENDING,
                availableAt: new Date(Date.now() + 60_000),
            },
        });

        const claimedEvents = await outboxRepository.claimOutboxEvents({
            dispatcherId: "dispatcher-future-test",
            batchSize: 50,
        });

        expect(
            claimedEvents.some((item) => item.id === event.id),
        ).toBe(false);

        const unchangedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(unchangedEvent.status).toBe(OutboxStatus.PENDING);
        expect(unchangedEvent.attempts).toBe(0);
        expect(unchangedEvent.lockedBy).toBeNull();
        expect(unchangedEvent.lockedUntil).toBeNull();
    }, 30_000);
    it("should reject invalid claim inputs", async () => {
        await expect(
            outboxRepository.claimOutboxEvents({
                dispatcherId: "   ",
                batchSize: 10,
            }),
        ).rejects.toThrow("Dispatcher ID cannot be empty");

        await expect(
            outboxRepository.claimOutboxEvents({
                dispatcherId: "dispatcher-invalid",
                batchSize: 0,
            }),
        ).rejects.toThrow("Batch size must be a positive integer");

        await expect(
            outboxRepository.claimOutboxEvents({
                dispatcherId: "dispatcher-invalid",
                batchSize: 1.5,
            }),
        ).rejects.toThrow("Batch size must be a positive integer");
    }, 30_000);
    it("should mark an event as published when acknowledged by its owner", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_PUBLISH_TEST",
                queueName: "default",
                payload: { message: "Testing successful acknowledgement" },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:publish:1`,
                payload: { jobId: job.id },
                status: OutboxStatus.PENDING,
                availableAt: new Date(Date.now() - 60_000),
            },
        });

        const dispatcherId = "dispatcher-publish-test";

        const claimedEvents = await outboxRepository.claimOutboxEvents({
            dispatcherId,
            batchSize: 50,
        });

        expect(
            claimedEvents.some((item) => item.id === event.id),
        ).toBe(true);

        const acknowledged = await outboxRepository.markOutboxEventPublished({
            eventId: event.id,
            dispatcherId,
        });

        expect(acknowledged).toBe(true);

        const updatedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(updatedEvent.status).toBe(OutboxStatus.PUBLISHED);
        expect(updatedEvent.publishedAt).toBeInstanceOf(Date);
        expect(updatedEvent.lockedBy).toBeNull();
        expect(updatedEvent.lockedAt).toBeNull();
        expect(updatedEvent.lockedUntil).toBeNull();
    }, 30_000);
    it("should reject acknowledgement from a stale dispatcher", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_STALE_DISPATCHER_TEST",
                queueName: "default",
                payload: { message: "Testing stale dispatcher rejection" },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:stale:1`,
                payload: { jobId: job.id },
                status: OutboxStatus.PENDING,
                availableAt: new Date(Date.now() - 60_000),
            },
        });

        // Dispatcher A claims the event.
        const firstClaims = await outboxRepository.claimOutboxEvents({
            dispatcherId: "dispatcher-stale-a",
            batchSize: 50,
        });

        expect(firstClaims.some((item) => item.id === event.id)).toBe(true);

        // Simulate lease expiry.
        await prisma.outboxEvent.update({
            where: { id: event.id },
            data: {
                lockedUntil: new Date(Date.now() - 60_000),
            },
        });

        // Dispatcher B reclaims the event.
        const secondClaims = await outboxRepository.claimOutboxEvents({
            dispatcherId: "dispatcher-stale-b",
            batchSize: 50,
        });

        expect(secondClaims.some((item) => item.id === event.id)).toBe(true);

        // Dispatcher A must no longer have permission to acknowledge it.
        const staleAcknowledgement =
            await outboxRepository.markOutboxEventPublished({
                eventId: event.id,
                dispatcherId: "dispatcher-stale-a",
            });

        expect(staleAcknowledgement).toBe(false);

        const updatedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(updatedEvent.status).toBe(OutboxStatus.PROCESSING);
        expect(updatedEvent.lockedBy).toBe("dispatcher-stale-b");
        expect(updatedEvent.publishedAt).toBeNull();
        expect(updatedEvent.attempts).toBe(2);
    }, 30_000);
    it("should reject acknowledgement when the dispatcher's lease has expired", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_EXPIRED_ACK_TEST",
                queueName: "default",
                payload: { message: "Testing expired lease acknowledgement" },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:expired-ack:1`,
                payload: { jobId: job.id },
                status: OutboxStatus.PENDING,
                availableAt: new Date(Date.now() - 60_000),
            },
        });

        const dispatcherId = "dispatcher-expired-ack";

        const claimedEvents = await outboxRepository.claimOutboxEvents({
            dispatcherId,
            batchSize: 50,
        });

        expect(claimedEvents.some((item) => item.id === event.id)).toBe(true);

        // Expire the lease without changing dispatcher ownership.
        await prisma.outboxEvent.update({
            where: { id: event.id },
            data: {
                lockedUntil: new Date(Date.now() - 60_000),
            },
        });

        const acknowledged = await outboxRepository.markOutboxEventPublished({
            eventId: event.id,
            dispatcherId,
        });

        expect(acknowledged).toBe(false);

        const updatedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(updatedEvent.status).toBe(OutboxStatus.PROCESSING);
        expect(updatedEvent.lockedBy).toBe(dispatcherId);
        expect(updatedEvent.publishedAt).toBeNull();
    }, 30_000);
    it("should reject duplicate acknowledgement of a published event", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_DUPLICATE_ACK_TEST",
                queueName: "default",
                payload: { message: "Testing duplicate acknowledgement" },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:duplicate-ack:1`,
                payload: { jobId: job.id },
                status: OutboxStatus.PENDING,
                availableAt: new Date(Date.now() - 60_000),
            },
        });

        const dispatcherId = "dispatcher-duplicate-ack";

        const claimedEvents = await outboxRepository.claimOutboxEvents({
            dispatcherId,
            batchSize: 50,
        });

        expect(claimedEvents.some((item) => item.id === event.id)).toBe(true);

        const firstAcknowledgement =
            await outboxRepository.markOutboxEventPublished({
                eventId: event.id,
                dispatcherId,
            });

        expect(firstAcknowledgement).toBe(true);

        const secondAcknowledgement =
            await outboxRepository.markOutboxEventPublished({
                eventId: event.id,
                dispatcherId,
            });

        expect(secondAcknowledgement).toBe(false);

        const updatedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(updatedEvent.status).toBe(OutboxStatus.PUBLISHED);
        expect(updatedEvent.attempts).toBe(1);
    }, 30_000);
    it("should reschedule an event after a retryable failure", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_RETRY_TEST",
                queueName: "default",
                payload: { message: "Testing retryable failure" },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:retry:1`,
                payload: { jobId: job.id },
                status: OutboxStatus.PENDING,
                availableAt: new Date(Date.now() - 60_000),
            },
        });

        const dispatcherId = "dispatcher-retry-test";

        const claimedEvents = await outboxRepository.claimOutboxEvents({
            dispatcherId,
            batchSize: 50,
        });

        expect(claimedEvents.some((item) => item.id === event.id)).toBe(true);

        const beforeFailure = Date.now();
        const retryDelayMs = 5_000;

        const result = await outboxRepository.failOutboxEvent({
            eventId: event.id,
            dispatcherId,
            error: "Temporary Redis connection failure",
            retryable: true,
            retryDelayMs,
        });

        const updatedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(result).toEqual({ status: OutboxStatus.PENDING });
        expect(updatedEvent.status).toBe(OutboxStatus.PENDING);
        expect(updatedEvent.lastError).toBe(
            "Temporary Redis connection failure",
        );

        expect(updatedEvent.availableAt.getTime()).toBeGreaterThanOrEqual(
            beforeFailure + retryDelayMs - 1_000,
        );

        expect(updatedEvent.lockedBy).toBeNull();
        expect(updatedEvent.lockedAt).toBeNull();
        expect(updatedEvent.lockedUntil).toBeNull();
        expect(updatedEvent.attempts).toBe(1);
    }, 30_000);
    it("should permanently fail an event when the error is not retryable", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_PERMANENT_FAILURE_TEST",
                queueName: "default",
                payload: { message: "Testing permanent failure" },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:permanent:1`,
                payload: { jobId: job.id },
                status: OutboxStatus.PENDING,
                availableAt: new Date(Date.now() - 60_000),
            },
        });

        const dispatcherId = "dispatcher-permanent-test";

        const claimedEvents = await outboxRepository.claimOutboxEvents({
            dispatcherId,
            batchSize: 50,
        });

        expect(claimedEvents.some((item) => item.id === event.id)).toBe(true);

        const result = await outboxRepository.failOutboxEvent({
            eventId: event.id,
            dispatcherId,
            error: "Unsupported event type",
            retryable: false,
            retryDelayMs: 5_000,
        });

        const updatedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(result).toEqual({ status: OutboxStatus.FAILED });
        expect(updatedEvent.status).toBe(OutboxStatus.FAILED);
        expect(updatedEvent.lastError).toBe("Unsupported event type");
        expect(updatedEvent.lockedBy).toBeNull();
        expect(updatedEvent.lockedAt).toBeNull();
        expect(updatedEvent.lockedUntil).toBeNull();
        expect(updatedEvent.attempts).toBe(1);
    }, 30_000);
    it("should permanently fail an event when maximum attempts are exhausted", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_MAX_ATTEMPTS_TEST",
                queueName: "default",
                payload: { message: "Testing maximum attempts" },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:max-attempts:1`,
                payload: { jobId: job.id },
                status: OutboxStatus.PROCESSING,
                attempts: 5,
                lockedBy: "dispatcher-max-attempts",
                lockedAt: new Date(),
                lockedUntil: new Date(Date.now() + 60_000),
            },
        });

        const result = await outboxRepository.failOutboxEvent({
            eventId: event.id,
            dispatcherId: "dispatcher-max-attempts",
            error: "Redis connection repeatedly failed",
            retryable: true,
            retryDelayMs: 5_000,
        });

        const updatedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(result).toEqual({ status: OutboxStatus.FAILED });
        expect(updatedEvent.status).toBe(OutboxStatus.FAILED);
        expect(updatedEvent.attempts).toBe(5);
        expect(updatedEvent.lastError).toBe(
            "Redis connection repeatedly failed",
        );
        expect(updatedEvent.lockedBy).toBeNull();
        expect(updatedEvent.lockedUntil).toBeNull();
    }, 30_000);
    it("should reject failure updates from a stale dispatcher", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_STALE_FAILURE_TEST",
                queueName: "default",
                payload: { message: "Testing stale failure rejection" },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:stale-failure:1`,
                payload: { jobId: job.id },
                status: OutboxStatus.PENDING,
                availableAt: new Date(Date.now() - 60_000),
            },
        });

        // Dispatcher A claims the event.
        const firstClaims = await outboxRepository.claimOutboxEvents({
            dispatcherId: "dispatcher-failure-a",
            batchSize: 50,
        });

        expect(firstClaims.some((item) => item.id === event.id)).toBe(true);

        // Expire A's lease.
        await prisma.outboxEvent.update({
            where: { id: event.id },
            data: {
                lockedUntil: new Date(Date.now() - 60_000),
            },
        });

        // Dispatcher B reclaims the event.
        const secondClaims = await outboxRepository.claimOutboxEvents({
            dispatcherId: "dispatcher-failure-b",
            batchSize: 50,
        });

        expect(secondClaims.some((item) => item.id === event.id)).toBe(true);

        // A must not be allowed to update the event.
        const result = await outboxRepository.failOutboxEvent({
            eventId: event.id,
            dispatcherId: "dispatcher-failure-a",
            error: "Stale dispatcher error",
            retryable: true,
            retryDelayMs: 5_000,
        });

        expect(result).toBeNull();

        const updatedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(updatedEvent.status).toBe(OutboxStatus.PROCESSING);
        expect(updatedEvent.lockedBy).toBe("dispatcher-failure-b");
        expect(updatedEvent.attempts).toBe(2);
        expect(updatedEvent.lastError).toBeNull();
    }, 30_000);
    it("should permanently fail an expired event after maximum attempts", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_EXHAUSTED_CRASH_TEST",
                queueName: "default",
                payload: { message: "Testing crash after final attempt" },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:exhausted-crash:1`,
                payload: { jobId: job.id },
                status: OutboxStatus.PROCESSING,
                attempts: 5,
                lockedBy: "dispatcher-crashed",
                lockedAt: new Date(Date.now() - 120_000),
                lockedUntil: new Date(Date.now() - 60_000),
            },
        });

        // Another dispatcher runs the claim operation.
        const claimedEvents = await outboxRepository.claimOutboxEvents({
            dispatcherId: "dispatcher-recovery",
            batchSize: 50,
        });

        // The exhausted event must not be reclaimed.
        expect(
            claimedEvents.some((item) => item.id === event.id),
        ).toBe(false);

        const updatedEvent = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(updatedEvent.status).toBe(OutboxStatus.FAILED);
        expect(updatedEvent.attempts).toBe(5);
        expect(updatedEvent.lastError).toBe(
            "Maximum dispatch attempts exhausted after lease expiry",
        );
        expect(updatedEvent.lockedBy).toBeNull();
        expect(updatedEvent.lockedAt).toBeNull();
        expect(updatedEvent.lockedUntil).toBeNull();
    }, 30_000);
    it("should successfully renew an active lease", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_RENEW_SUCCESS_TEST",
                queueName: "default",
                payload: { message: "Testing successful renewal" },
                status: JobStatus.QUEUED,
            },
        });

        const dispatcherId = "dispatcher-renew-success";

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:renew-success`,
                payload: { jobId: job.id },
                status: OutboxStatus.PROCESSING,
                attempts: 1,
                lockedBy: dispatcherId,
                lockedAt: new Date(),
                lockedUntil: new Date(Date.now() + 10_000),
            },
        });

        const beforeRenewal = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        const renewed = await outboxRepository.renewOutboxLease({
            eventId: event.id,
            dispatcherId,
        });

        const afterRenewal = await prisma.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
        });

        expect(renewed).toBe(true);

        expect(afterRenewal.lockedUntil!.getTime()).toBeGreaterThan(
            beforeRenewal.lockedUntil!.getTime(),
        );

        expect(afterRenewal.lockedBy).toBe(dispatcherId);
        expect(afterRenewal.status).toBe(OutboxStatus.PROCESSING);
    }, 30_000);
    it("should reject lease renewal from another dispatcher", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_RENEW_WRONG_OWNER_TEST",
                queueName: "default",
                payload: { message: "Testing wrong dispatcher" },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:renew-wrong-owner`,
                payload: { jobId: job.id },
                status: OutboxStatus.PROCESSING,
                attempts: 1,
                lockedBy: "dispatcher-original",
                lockedAt: new Date(),
                lockedUntil: new Date(Date.now() + 30_000),
            },
        });

        const renewed = await outboxRepository.renewOutboxLease({
            eventId: event.id,
            dispatcherId: "dispatcher-unauthorized",
        });

        expect(renewed).toBe(false);
    }, 30_000);
    it("should reject renewal when the lease has expired", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_RENEW_EXPIRED_TEST",
                queueName: "default",
                payload: { message: "Testing expired lease" },
                status: JobStatus.QUEUED,
            },
        });

        const dispatcherId = "dispatcher-renew-expired";

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:renew-expired`,
                payload: { jobId: job.id },
                status: OutboxStatus.PROCESSING,
                attempts: 1,
                lockedBy: dispatcherId,
                lockedAt: new Date(Date.now() - 60_000),
                lockedUntil: new Date(Date.now() - 10_000),
            },
        });

        const renewed = await outboxRepository.renewOutboxLease({
            eventId: event.id,
            dispatcherId,
        });

        expect(renewed).toBe(false);
    }, 30_000);
    it("should reject renewal for an already published event", async () => {
        const job = await prisma.job.create({
            data: {
                userId,
                type: "OUTBOX_RENEW_PUBLISHED_TEST",
                queueName: "default",
                payload: { message: "Testing published event" },
                status: JobStatus.QUEUED,
            },
        });

        const event = await prisma.outboxEvent.create({
            data: {
                jobId: job.id,
                eventType: "JOB_QUEUED",
                dedupeKey: `outbox-test:${job.id}:renew-published`,
                payload: { jobId: job.id },
                status: OutboxStatus.PUBLISHED,
                attempts: 1,
                publishedAt: new Date(),
            },
        });

        const renewed = await outboxRepository.renewOutboxLease({
            eventId: event.id,
            dispatcherId: "dispatcher-renew-published",
        });

        expect(renewed).toBe(false);
    }, 30_000);
    it("should return false when the event does not exist", async () => {
        const renewed = await outboxRepository.renewOutboxLease({
            eventId: randomUUID(),
            dispatcherId: "dispatcher-missing-event",
        });

        expect(renewed).toBe(false);
    }, 30_000);
});
