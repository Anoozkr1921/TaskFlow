
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import type { Queue } from "bullmq";
const { env } = await import("../../src/config/env.js");
import type { ClaimedOutboxEvent } from "../../src/modules/outbox/outbox.types.js";

jest.unstable_mockModule("../../src/config/queue-registry.js", () => ({
    queueRegistry: {
        getQueue: jest.fn<(queueName: string) => Queue>(),
    },
}));

const { queueRegistry } = await import(
    "../../src/config/queue-registry.js"
);

const { outboxRepository } = await import(
    "../../src/modules/outbox/outbox.repository.js"
);

const { dispatcherService } = await import(
    "../../src/modules/outbox-dispatcher/dispatcher.service.js"
);

const { OUTBOX_EVENT_TYPES } = await import(
    "../../src/modules/outbox/outbox.constants.js"
);

describe("Dispatcher Service Unit Tests", () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    const createEvent = (): ClaimedOutboxEvent => ({
        id: "11111111-1111-4111-8111-111111111111",
        jobId: "22222222-2222-4222-8222-222222222222",
        eventType: OUTBOX_EVENT_TYPES.JOB_QUEUED,
        dedupeKey: "job:22222222-2222-4222-8222-222222222222:queue:1",
        payload: {
            jobId: "22222222-2222-4222-8222-222222222222",
            type: "SEND_EMAIL",
            queueName: "emails",
            payload: {
                to: "user@example.com",
            },
            queueGeneration: 1,
        },
        attempts: 1,
        lockedBy: "dispatcher-test",
        leaseExpiresAt: new Date(Date.now() + 30_000),
    });

    describe("processOutboxEvent()", () => {
        it("should publish an event and acknowledge it successfully", async () => {
            const event = createEvent();

            const addSpy = jest.fn<Queue["add"]>().mockResolvedValue({} as never);

            const queue = {
                add: addSpy,
            } as unknown as Queue;

            const getQueueSpy = jest
                .spyOn(queueRegistry, "getQueue")
                .mockReturnValue(queue);

            const acknowledgeSpy = jest
                .spyOn(outboxRepository, "markOutboxEventPublished")
                .mockResolvedValue(true);

            const failSpy = jest.spyOn(
                outboxRepository,
                "failOutboxEvent",
            );

            const result =
                await dispatcherService.processOutboxEvent(event);

            expect(getQueueSpy).toHaveBeenCalledWith("emails");

            expect(addSpy).toHaveBeenCalledWith(
                "SEND_EMAIL",
                expect.objectContaining({
                    jobId: event.jobId,
                    type: "SEND_EMAIL",
                    queueName: "emails",
                    queueGeneration: 1,
                    payload: {
                        to: "user@example.com",
                    },
                }),
                {
                    jobId: event.id,
                },
            );

            expect(acknowledgeSpy).toHaveBeenCalledWith({
                eventId: event.id,
                dispatcherId: event.lockedBy,
            });

            expect(failSpy).not.toHaveBeenCalled();

            expect(result).toBe("PUBLISHED");
        }, 30_000);
        it("should schedule a retry when queue publishing fails", async () => {
            const event = createEvent();

            const addSpy = jest
                .fn<Queue["add"]>()
                .mockRejectedValue(new Error("Redis connection failed"));

            const queue = {
                add: addSpy,
            } as unknown as Queue;

            jest.spyOn(queueRegistry, "getQueue").mockReturnValue(queue);

            const acknowledgeSpy = jest.spyOn(
                outboxRepository,
                "markOutboxEventPublished",
            );

            const failSpy = jest
                .spyOn(outboxRepository, "failOutboxEvent")
                .mockResolvedValue({ status: "PENDING" });

            const randomSpy = jest.spyOn(Math, "random").mockReturnValue(0.5);

            const result = await dispatcherService.processOutboxEvent(event);

            expect(addSpy).toHaveBeenCalledTimes(1);

            expect(failSpy).toHaveBeenCalledWith({
                eventId: event.id,
                dispatcherId: event.lockedBy,
                error: "Redis connection failed",
                retryable: true,
                retryDelayMs: 500,
            });

            expect(acknowledgeSpy).not.toHaveBeenCalled();

            expect(result).toBe("RETRY_SCHEDULED");
            expect(randomSpy).toHaveBeenCalledTimes(1);
        }, 30_000);
        it("should permanently fail an event with an invalid payload", async () => {
            const event = createEvent();

            event.payload = {
                jobId: event.jobId,
                type: "",
                queueName: "emails",
                payload: {
                    to: "user@example.com",
                },
                queueGeneration: 1,
            };

            const getQueueSpy = jest.spyOn(queueRegistry, "getQueue");

            const acknowledgeSpy = jest.spyOn(
                outboxRepository,
                "markOutboxEventPublished",
            );

            const failSpy = jest
                .spyOn(outboxRepository, "failOutboxEvent")
                .mockResolvedValue({ status: "FAILED" });

            const result = await dispatcherService.processOutboxEvent(event);

            expect(getQueueSpy).not.toHaveBeenCalled();

            expect(acknowledgeSpy).not.toHaveBeenCalled();

            expect(failSpy).toHaveBeenCalledWith({
                eventId: event.id,
                dispatcherId: event.lockedBy,
                error: expect.stringContaining("Invalid outbox event payload"),
                retryable: false,
                retryDelayMs: 0,
            });

            expect(result).toBe("FAILED");
        }, 30_000);
        it("should publish an event and acknowledge it successfully", async () => {
            const event = createEvent();

            const addSpy = jest.fn<Queue["add"]>().mockResolvedValue({} as never);

            const queue = {
                add: addSpy,
            } as unknown as Queue;

            const getQueueSpy = jest
                .spyOn(queueRegistry, "getQueue")
                .mockReturnValue(queue);

            const acknowledgeSpy = jest
                .spyOn(outboxRepository, "markOutboxEventPublished")
                .mockResolvedValue(true);

            const failSpy = jest.spyOn(
                outboxRepository,
                "failOutboxEvent",
            );

            const result =
                await dispatcherService.processOutboxEvent(event);

            expect(getQueueSpy).toHaveBeenCalledWith("emails");

            expect(addSpy).toHaveBeenCalledWith(
                "SEND_EMAIL",
                expect.objectContaining({
                    jobId: event.jobId,
                    type: "SEND_EMAIL",
                    queueName: "emails",
                    queueGeneration: 1,
                    payload: {
                        to: "user@example.com",
                    },
                }),
                {
                    jobId: event.id,
                },
            );

            expect(acknowledgeSpy).toHaveBeenCalledWith({
                eventId: event.id,
                dispatcherId: event.lockedBy,
            });

            expect(failSpy).not.toHaveBeenCalled();

            expect(result).toBe("PUBLISHED");
        }, 30_000);
        it("should schedule a retry when queue publishing fails", async () => {
            const event = createEvent();

            const addSpy = jest
                .fn<Queue["add"]>()
                .mockRejectedValue(new Error("Redis connection failed"));

            const queue = {
                add: addSpy,
            } as unknown as Queue;

            jest.spyOn(queueRegistry, "getQueue").mockReturnValue(queue);

            const acknowledgeSpy = jest.spyOn(
                outboxRepository,
                "markOutboxEventPublished",
            );

            const failSpy = jest
                .spyOn(outboxRepository, "failOutboxEvent")
                .mockResolvedValue({ status: "PENDING" });

            const randomSpy = jest.spyOn(Math, "random").mockReturnValue(0.5);

            const result = await dispatcherService.processOutboxEvent(event);

            expect(addSpy).toHaveBeenCalledTimes(1);

            expect(failSpy).toHaveBeenCalledWith({
                eventId: event.id,
                dispatcherId: event.lockedBy,
                error: "Redis connection failed",
                retryable: true,
                retryDelayMs: 500,
            });

            expect(acknowledgeSpy).not.toHaveBeenCalled();

            expect(result).toBe("RETRY_SCHEDULED");
            expect(randomSpy).toHaveBeenCalledTimes(1);
        }, 30_000);
        it("should permanently fail an event with an invalid payload", async () => {
            const event = createEvent();

            event.payload = {
                jobId: event.jobId,
                type: "",
                queueName: "emails",
                payload: {
                    to: "user@example.com",
                },
                queueGeneration: 1,
            };

            const getQueueSpy = jest.spyOn(queueRegistry, "getQueue");

            const acknowledgeSpy = jest.spyOn(
                outboxRepository,
                "markOutboxEventPublished",
            );

            const failSpy = jest
                .spyOn(outboxRepository, "failOutboxEvent")
                .mockResolvedValue({ status: "FAILED" });

            const result = await dispatcherService.processOutboxEvent(event);

            expect(getQueueSpy).not.toHaveBeenCalled();

            expect(acknowledgeSpy).not.toHaveBeenCalled();

            expect(failSpy).toHaveBeenCalledWith({
                eventId: event.id,
                dispatcherId: event.lockedBy,
                error: expect.stringContaining("Invalid outbox event payload"),
                retryable: false,
                retryDelayMs: 0,
            });

            expect(result).toBe("FAILED");
        }, 30_000);

        it("should permanently fail an unsupported outbox event type", async () => {
            const event = createEvent();

            Object.assign(event, {
                eventType: "UNKNOWN_EVENT",
            });

            const getQueueSpy = jest.spyOn(queueRegistry, "getQueue");

            const failSpy = jest
                .spyOn(outboxRepository, "failOutboxEvent")
                .mockResolvedValue({ status: "FAILED" });

            const result = await dispatcherService.processOutboxEvent(event);

            expect(getQueueSpy).not.toHaveBeenCalled();

            expect(failSpy).toHaveBeenCalledWith({
                eventId: event.id,
                dispatcherId: event.lockedBy,
                error: expect.stringContaining("Unsupported outbox event type"),
                retryable: false,
                retryDelayMs: 0,
            });

            expect(result).toBe("FAILED");
        }, 30_000);

        it("should permanently fail when payload job ID does not match event job ID", async () => {
            const event = createEvent();

            event.payload = {
                jobId: "33333333-3333-4333-8333-333333333333",
                type: "SEND_EMAIL",
                queueName: "emails",
                payload: {
                    to: "user@example.com",
                },
                queueGeneration: 1,
            };

            const getQueueSpy = jest.spyOn(queueRegistry, "getQueue");

            const failSpy = jest
                .spyOn(outboxRepository, "failOutboxEvent")
                .mockResolvedValue({ status: "FAILED" });

            const result = await dispatcherService.processOutboxEvent(event);

            expect(getQueueSpy).not.toHaveBeenCalled();

            expect(failSpy).toHaveBeenCalledWith({
                eventId: event.id,
                dispatcherId: event.lockedBy,
                error: "Outbox event job ID does not match its payload",
                retryable: false,
                retryDelayMs: 0,
            });

            expect(result).toBe("FAILED");
        }, 30_000);

        it("should return LEASE_LOST when failure update is rejected", async () => {
            const event = createEvent();

            const addSpy = jest
                .fn<Queue["add"]>()
                .mockRejectedValue(new Error("Redis connection failed"));

            const queue = {
                add: addSpy,
            } as unknown as Queue;

            jest.spyOn(queueRegistry, "getQueue").mockReturnValue(queue);

            const failSpy = jest
                .spyOn(outboxRepository, "failOutboxEvent")
                .mockResolvedValue(null);

            const acknowledgeSpy = jest.spyOn(
                outboxRepository,
                "markOutboxEventPublished",
            );

            const result = await dispatcherService.processOutboxEvent(event);

            expect(failSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    eventId: event.id,
                    dispatcherId: event.lockedBy,
                    retryable: true,
                }),
            );

            expect(acknowledgeSpy).not.toHaveBeenCalled();

            expect(result).toBe("LEASE_LOST");
        }, 30_000);

        it("should return ACKNOWLEDGEMENT_REJECTED when publication acknowledgement fails", async () => {
            const event = createEvent();

            const addSpy = jest
                .fn<Queue["add"]>()
                .mockResolvedValue({} as never);

            const queue = {
                add: addSpy,
            } as unknown as Queue;

            jest.spyOn(queueRegistry, "getQueue").mockReturnValue(queue);

            const acknowledgeSpy = jest
                .spyOn(outboxRepository, "markOutboxEventPublished")
                .mockResolvedValue(false);

            const failSpy = jest.spyOn(
                outboxRepository,
                "failOutboxEvent",
            );

            const result = await dispatcherService.processOutboxEvent(event);

            expect(addSpy).toHaveBeenCalledTimes(1);

            expect(acknowledgeSpy).toHaveBeenCalledWith({
                eventId: event.id,
                dispatcherId: event.lockedBy,
            });

            expect(failSpy).not.toHaveBeenCalled();

            expect(result).toBe("ACKNOWLEDGEMENT_REJECTED");
        }, 30_000);

        it("should propagate errors when publication acknowledgement throws", async () => {
            const event = createEvent();

            const addSpy = jest
                .fn<Queue["add"]>()
                .mockResolvedValue({} as never);

            const queue = {
                add: addSpy,
            } as unknown as Queue;

            jest.spyOn(queueRegistry, "getQueue").mockReturnValue(queue);

            const acknowledgeSpy = jest
                .spyOn(outboxRepository, "markOutboxEventPublished")
                .mockRejectedValue(new Error("Database unavailable"));

            const failSpy = jest.spyOn(
                outboxRepository,
                "failOutboxEvent",
            );

            await expect(
                dispatcherService.processOutboxEvent(event),
            ).rejects.toThrow("Database unavailable");

            expect(addSpy).toHaveBeenCalledTimes(1);

            expect(acknowledgeSpy).toHaveBeenCalledTimes(1);

            expect(failSpy).not.toHaveBeenCalled();
        }, 30_000);

        it("should return FAILED when retryable attempts are exhausted", async () => {
            const event = createEvent();
            event.attempts = 5;

            const addSpy = jest
                .fn<Queue["add"]>()
                .mockRejectedValue(new Error("Redis connection failed"));

            const queue = {
                add: addSpy,
            } as unknown as Queue;

            jest.spyOn(queueRegistry, "getQueue").mockReturnValue(queue);

            const failSpy = jest
                .spyOn(outboxRepository, "failOutboxEvent")
                .mockResolvedValue({ status: "FAILED" });

            const randomSpy = jest.spyOn(Math, "random").mockReturnValue(0.5);

            const result = await dispatcherService.processOutboxEvent(event);

            expect(failSpy).toHaveBeenCalledWith({
                eventId: event.id,
                dispatcherId: event.lockedBy,
                error: "Redis connection failed",
                retryable: true,
                retryDelayMs: 8000,
            });

            expect(result).toBe("FAILED");

            expect(randomSpy).toHaveBeenCalledTimes(1);
        }, 30_000);

        it("should permanently fail an event with an invalid queue name", async () => {
            const event = createEvent();

            event.payload = {
                jobId: event.jobId,
                type: "SEND_EMAIL",
                queueName: "invalid queue name!",
                payload: {
                    to: "user@example.com",
                },
                queueGeneration: 1,
            };

            const getQueueSpy = jest.spyOn(queueRegistry, "getQueue");

            const failSpy = jest
                .spyOn(outboxRepository, "failOutboxEvent")
                .mockResolvedValue({ status: "FAILED" });

            const result = await dispatcherService.processOutboxEvent(event);

            expect(getQueueSpy).not.toHaveBeenCalled();

            expect(failSpy).toHaveBeenCalledWith({
                eventId: event.id,
                dispatcherId: event.lockedBy,
                error: expect.stringContaining("Invalid outbox event payload"),
                retryable: false,
                retryDelayMs: 0,
            });

            expect(result).toBe("FAILED");
        }, 30_000);

        it("should renew the lease during publication and acknowledge successfully", async () => {
            jest.useFakeTimers();

            const event = createEvent();

            let finishPublication!: (
                value: Awaited<ReturnType<Queue["add"]>>
            ) => void;

            const addSpy = jest.fn<Queue["add"]>(
                () => new Promise((resolve) => {
                    finishPublication = resolve;
                }),
            );

            const queue = { add: addSpy } as unknown as Queue;

            jest.spyOn(queueRegistry, "getQueue").mockReturnValue(queue);

            const renewSpy = jest
                .spyOn(outboxRepository, "renewOutboxLease")
                .mockResolvedValue(true);

            const acknowledgeSpy = jest
                .spyOn(outboxRepository, "markOutboxEventPublished")
                .mockResolvedValue(true);

            const resultPromise =
                dispatcherService.processOutboxEvent(event);

            await jest.advanceTimersByTimeAsync(
                env.OUTBOX_LEASE_RENEW_INTERVAL_MS,
            );

            expect(renewSpy).toHaveBeenCalledWith({
                eventId: event.id,
                dispatcherId: event.lockedBy,
            });

            finishPublication(
                {} as Awaited<ReturnType<Queue["add"]>>
            );

            await expect(resultPromise).resolves.toBe("PUBLISHED");

            expect(acknowledgeSpy).toHaveBeenCalledTimes(1);

            jest.useRealTimers();
        }, 30_000);

        it("should not acknowledge or fail an event when heartbeat detects lease loss", async () => {
            jest.useFakeTimers();

            const event = createEvent();

            let finishPublication!: (
                value: Awaited<ReturnType<Queue["add"]>>
            ) => void;

            const addSpy = jest.fn<Queue["add"]>(
                () => new Promise((resolve) => {
                    finishPublication = resolve;
                }),
            );

            const queue = { add: addSpy } as unknown as Queue;

            jest.spyOn(queueRegistry, "getQueue").mockReturnValue(queue);

            const renewSpy = jest
                .spyOn(outboxRepository, "renewOutboxLease")
                .mockResolvedValue(false);

            const acknowledgeSpy = jest.spyOn(
                outboxRepository,
                "markOutboxEventPublished",
            );

            const failSpy = jest.spyOn(
                outboxRepository,
                "failOutboxEvent",
            );

            const resultPromise =
                dispatcherService.processOutboxEvent(event);

            await jest.advanceTimersByTimeAsync(
                env.OUTBOX_LEASE_RENEW_INTERVAL_MS,
            );

            expect(renewSpy).toHaveBeenCalledTimes(1);

            finishPublication(
                {} as Awaited<ReturnType<Queue["add"]>>
            );

            await expect(resultPromise).resolves.toBe("LEASE_LOST");

            expect(acknowledgeSpy).not.toHaveBeenCalled();
            expect(failSpy).not.toHaveBeenCalled();

            jest.useRealTimers();
        }, 30_000);

        it("should propagate heartbeat errors without acknowledging or failing the event", async () => {
            jest.useFakeTimers();

            const event = createEvent();

            let finishPublication!: (
                value: Awaited<ReturnType<Queue["add"]>>
            ) => void;

            const addSpy = jest.fn<Queue["add"]>(
                () => new Promise((resolve) => {
                    finishPublication = resolve;
                }),
            );

            const queue = { add: addSpy } as unknown as Queue;

            jest.spyOn(queueRegistry, "getQueue").mockReturnValue(queue);

            const renewSpy = jest
                .spyOn(outboxRepository, "renewOutboxLease")
                .mockRejectedValue(new Error("Database unavailable"));

            const acknowledgeSpy = jest.spyOn(
                outboxRepository,
                "markOutboxEventPublished",
            );

            const failSpy = jest.spyOn(
                outboxRepository,
                "failOutboxEvent",
            );

            const resultPromise =
                dispatcherService.processOutboxEvent(event);

            await jest.advanceTimersByTimeAsync(
                env.OUTBOX_LEASE_RENEW_INTERVAL_MS,
            );

            expect(renewSpy).toHaveBeenCalledTimes(1);

            finishPublication(
                {} as Awaited<ReturnType<Queue["add"]>>
            );

            await expect(resultPromise).rejects.toThrow(
                "Database unavailable",
            );

            expect(acknowledgeSpy).not.toHaveBeenCalled();
            expect(failSpy).not.toHaveBeenCalled();

            jest.useRealTimers();
        }, 30_000);


    });
});
