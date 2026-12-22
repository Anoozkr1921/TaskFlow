
import type { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../config/database.js";
import { env } from "../../config/env.js";
import type {
    ClaimOutboxEventsInput,
    ClaimedOutboxEvent,
    CreateOutboxEventInput,
    MarkOutboxEventPublishedInput,
    FailOutboxEventInput,
    FailOutboxEventResult,
    RenewOutboxLeaseInput,
} from "./outbox.types.js";

export const outboxRepository = {
    async createOutboxEvent(
        tx: Prisma.TransactionClient,
        input: CreateOutboxEventInput,
    ): Promise<void> {
        await tx.outboxEvent.create({
            data: {
                jobId: input.jobId,
                eventType: input.eventType,
                dedupeKey: input.dedupeKey,
                payload: input.payload as Prisma.InputJsonObject,
                ...(input.availableAt
                    ? { availableAt: input.availableAt }
                    : {}),
            },
        });
    },

    async claimOutboxEvents(
        input: ClaimOutboxEventsInput,
    ): Promise<ClaimedOutboxEvent[]> {
        if (!input.dispatcherId.trim()) {
            throw new Error("Dispatcher ID cannot be empty");
        }

        if (!Number.isInteger(input.batchSize) || input.batchSize <= 0) {
            throw new Error("Batch size must be a positive integer");
        }

        const leaseDurationMs = env.OUTBOX_LEASE_DURATION_MS;
        const maxAttempts = env.OUTBOX_MAX_ATTEMPTS;

        return prisma.$transaction(
            async (tx) => {
                // Recover expired events that have exhausted
                // their maximum dispatch attempts.
                await tx.$executeRaw`
                    UPDATE outbox_events
                    SET
                        status = 'FAILED',
                        last_error = COALESCE(
                            last_error,
                            'Maximum dispatch attempts exhausted after lease expiry'
                        ),
                        locked_by = NULL,
                        locked_at = NULL,
                        locked_until = NULL,
                        updated_at = clock_timestamp()
                    WHERE
                        status = 'PROCESSING'
                        AND locked_until <= clock_timestamp()
                        AND attempts >= ${maxAttempts};
                `;

                // Claim pending events and expired events
                // that still have attempts remaining.
                const events = await tx.$queryRaw<ClaimedOutboxEvent[]>`
                    WITH claimable_events AS (
                        SELECT id
                        FROM outbox_events
                        WHERE
                            (
                                status = 'PENDING'
                                AND available_at <= clock_timestamp()
                            )
                            OR
                            (
                                status = 'PROCESSING'
                                AND locked_until <= clock_timestamp()
                                AND attempts < ${maxAttempts}
                            )
                        ORDER BY created_at ASC, id ASC
                        FOR UPDATE SKIP LOCKED
                        LIMIT ${input.batchSize}
                    )
                    UPDATE outbox_events AS event
                    SET
                        status = 'PROCESSING',
                        locked_by = ${input.dispatcherId},
                        locked_at = clock_timestamp(),
                        locked_until = clock_timestamp()
                            + (${leaseDurationMs} * INTERVAL '1 millisecond'),
                        attempts = event.attempts + 1,
                        updated_at = clock_timestamp()
                    FROM claimable_events
                    WHERE event.id = claimable_events.id
                    RETURNING
                        event.id,
                        event.job_id AS "jobId",
                        event.event_type AS "eventType",
                        event.dedupe_key AS "dedupeKey",
                        event.payload,
                        event.attempts,
                        event.locked_by AS "lockedBy",
                        event.locked_until AS "leaseExpiresAt";
                `;

                return events;
            },
            {
                maxWait: 10_000,
                timeout: 30_000,
            },
        );
    },

    async markOutboxEventPublished(
        input: MarkOutboxEventPublishedInput,
    ): Promise<boolean> {
        if (!input.eventId.trim()) {
            throw new Error("Event ID cannot be empty");
        }

        if (!input.dispatcherId.trim()) {
            throw new Error("Dispatcher ID cannot be empty");
        }

        const updatedRows = await prisma.$executeRaw`
    UPDATE outbox_events
    SET
        status = 'PUBLISHED',
        published_at = clock_timestamp(),
        locked_by = NULL,
        locked_at = NULL,
        locked_until = NULL,
        last_error = NULL,
        updated_at = clock_timestamp()
    WHERE
        id = ${input.eventId}::uuid
        AND status = 'PROCESSING'
        AND locked_by = ${input.dispatcherId}
        AND locked_until > clock_timestamp();
`;

        return updatedRows === 1;
    },

    async failOutboxEvent(
        input: FailOutboxEventInput,
    ): Promise<FailOutboxEventResult | null> {
        if (!input.eventId.trim()) {
            throw new Error("Event ID cannot be empty");
        }

        if (!input.dispatcherId.trim()) {
            throw new Error("Dispatcher ID cannot be empty");
        }

        if (!input.error.trim()) {
            throw new Error("Error message cannot be empty");
        }

        if (
            !Number.isInteger(input.retryDelayMs) ||
            input.retryDelayMs < 0
        ) {
            throw new Error("Retry delay must be a non-negative integer");
        }

        const maxAttempts = env.OUTBOX_MAX_ATTEMPTS;

        const result = await prisma.$queryRaw<FailOutboxEventResult[]>`
            UPDATE outbox_events
            SET
                status = CASE
                    WHEN ${input.retryable}
                        AND attempts < ${maxAttempts}
                    THEN 'PENDING'::"OutboxStatus"
                    ELSE 'FAILED'::"OutboxStatus"
                END,

                available_at = CASE
                    WHEN ${input.retryable}
                        AND attempts < ${maxAttempts}
                    THEN clock_timestamp()
                        + (${input.retryDelayMs} * INTERVAL '1 millisecond')
                    ELSE available_at
                END,

                last_error = ${input.error},
                locked_by = NULL,
                locked_at = NULL,
                locked_until = NULL,
                updated_at = clock_timestamp()

            WHERE
                id = ${input.eventId}::uuid
                AND status = 'PROCESSING'
                AND locked_by = ${input.dispatcherId}
                AND locked_until > clock_timestamp()

            RETURNING status;
        `;

        return result[0] ?? null;
    },

    async renewOutboxLease(
        input: RenewOutboxLeaseInput,
    ): Promise<boolean> {
        if (!input.eventId.trim()) {
            throw new Error("Event ID cannot be empty");
        }

        if (!input.dispatcherId.trim()) {
            throw new Error("Dispatcher ID cannot be empty");
        }

        const leaseDurationMs = env.OUTBOX_LEASE_DURATION_MS;

        const updatedRows = await prisma.$executeRaw`
        UPDATE outbox_events
        SET
            locked_until = clock_timestamp()
                + (${leaseDurationMs} * INTERVAL '1 millisecond'),
            updated_at = clock_timestamp()
        WHERE
            id = ${input.eventId}::uuid
            AND status = 'PROCESSING'
            AND locked_by = ${input.dispatcherId}
            AND locked_until > clock_timestamp();
    `;

        return updatedRows === 1;
    },

};
