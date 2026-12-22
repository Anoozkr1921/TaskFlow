import { OUTBOX_EVENT_TYPES } from "../outbox/outbox.constants.js";
import type { ClaimedOutboxEvent } from "../outbox/outbox.types.js";
import logger from "../../config/logger.js";
import { queueRegistry } from "../../config/queue-registry.js";
import { jobQueuePayloadSchema } from "./dispatcher.schema.js";
import { PermanentDispatchError } from "./dispatcher.errors.js";
import { outboxRepository } from "../outbox/outbox.repository.js";
import { calculateDispatchRetryDelay } from "./dispatcher.util.js";
import { env } from "../../config/env.js";
import { runWithLeaseHeartbeat } from "./dispatcher.lease.util.js";
import { processWithConcurrency } from "./dispatcher.batch.util.js";
import type {
    DispatcherBatchResult,
    ProcessOutboxEventResult,
    DispatcherEventResult,
} from "./dispatcher.types.js";

export const dispatcherService = {
    async publishOutboxEvent(
        event: ClaimedOutboxEvent,
    ): Promise<void> {
        // Validate the event type at runtime.
        if (!Object.values(OUTBOX_EVENT_TYPES).includes(event.eventType)) {
            throw new PermanentDispatchError(
                `Unsupported outbox event type: ${event.eventType}`,
            );
        }

        // Validate the JSON payload.
        const parsedPayload = jobQueuePayloadSchema.safeParse(event.payload);

        if (!parsedPayload.success) {
            throw new PermanentDispatchError(
                `Invalid outbox event payload: ${parsedPayload.error.message}`,
            );
        }

        const payload = parsedPayload.data;

        // Ensure the event and its payload reference the same job.
        if (payload.jobId !== event.jobId) {
            throw new PermanentDispatchError(
                "Outbox event job ID does not match its payload",
            );
        }

        // Get the appropriate BullMQ queue.
        const queue = queueRegistry.getQueue(payload.queueName);

        // Publish the job using a stable event ID.
        await queue.add(
            payload.type,
            payload,
            {
                jobId: event.id,
            },
        );
    },


    async processOutboxEvent(
        event: ClaimedOutboxEvent,
    ): Promise<ProcessOutboxEventResult> {
        const heartbeatResult = await runWithLeaseHeartbeat(
            async () => {
                try {
                    await this.publishOutboxEvent(event);

                    return {
                        success: true as const,
                    };
                } catch (error) {
                    return {
                        success: false as const,
                        error,
                    };
                }
            },
            {
                intervalMs: env.OUTBOX_LEASE_RENEW_INTERVAL_MS,
                renewLease: () =>
                    outboxRepository.renewOutboxLease({
                        eventId: event.id,
                        dispatcherId: event.lockedBy,
                    }),
            },
        );

        // The dispatcher no longer owns the lease.
        if (heartbeatResult.leaseLost) {
            return "LEASE_LOST";
        }

        // Publication failed, but lease ownership is still valid.
        if (!heartbeatResult.value.success) {
            const error = heartbeatResult.value.error;

            const retryable = !(error instanceof PermanentDispatchError);

            const errorMessage =
                error instanceof Error
                    ? error.message
                    : "Unknown dispatcher error";

            const retryDelayMs = retryable
                ? calculateDispatchRetryDelay(event.attempts)
                : 0;

            const failureResult =
                await outboxRepository.failOutboxEvent({
                    eventId: event.id,
                    dispatcherId: event.lockedBy,
                    error: errorMessage,
                    retryable,
                    retryDelayMs,
                });

            if (!failureResult) {
                return "LEASE_LOST";
            }

            return failureResult.status === "PENDING"
                ? "RETRY_SCHEDULED"
                : "FAILED";
        }

        // Publication succeeded. Acknowledge only after heartbeat stops.
        const acknowledged =
            await outboxRepository.markOutboxEventPublished({
                eventId: event.id,
                dispatcherId: event.lockedBy,
            });

        if (!acknowledged) {
            return "ACKNOWLEDGEMENT_REJECTED";
        }

        return "PUBLISHED";
    },


    async runDispatcherBatch(
        dispatcherId: string,
    ): Promise<DispatcherBatchResult> {
        // Step 1: Claim a batch of events from PostgreSQL.
        const events = await outboxRepository.claimOutboxEvents({
            dispatcherId,
            batchSize: env.OUTBOX_BATCH_SIZE,
        });

        // Step 2: Initialize the batch result.
        const batchResult: DispatcherBatchResult = {
            claimed: events.length,
            published: 0,
            acknowledgementRejected: 0,
            retryScheduled: 0,
            failed: 0,
            leaseLost: 0,
            processingErrors: 0,
        };

        // Step 3: Process events with bounded concurrency.
        const results = await processWithConcurrency<
            ClaimedOutboxEvent,
            DispatcherEventResult
        >(
            events,
            env.OUTBOX_DISPATCH_CONCURRENCY,
            async (event: ClaimedOutboxEvent): Promise<DispatcherEventResult> => {
                try {
                    return await this.processOutboxEvent(event);
                } catch (error) {
                    logger.error(
                        {
                            error,
                            eventId: event.id,
                            jobId: event.jobId,
                            dispatcherId,
                        },
                        "Unexpected error while processing outbox event",
                    );

                    return "PROCESSING_ERROR";
                }
            },
        );

        // Step 4: Aggregate individual event outcomes.
        for (const result of results) {
            switch (result) {
                case "PUBLISHED":
                    batchResult.published++;
                    break;

                case "ACKNOWLEDGEMENT_REJECTED":
                    batchResult.acknowledgementRejected++;
                    break;

                case "RETRY_SCHEDULED":
                    batchResult.retryScheduled++;
                    break;

                case "FAILED":
                    batchResult.failed++;
                    break;

                case "LEASE_LOST":
                    batchResult.leaseLost++;
                    break;

                case "PROCESSING_ERROR":
                    batchResult.processingErrors++;
                    break;
            }
        }

        return batchResult;
    },


};