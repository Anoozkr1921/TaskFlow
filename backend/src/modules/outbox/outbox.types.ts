
import type { JsonValue } from "../../utils/json.util.js";
import type { OutboxEventType } from "./outbox.constants.js";

/**
 * Input required to create an outbox event.
 */
export interface CreateOutboxEventInput {
    jobId: string;
    eventType: OutboxEventType;
    dedupeKey: string;
    payload: JsonValue;
    availableAt?: Date;
}


/**
 * Input required to claim pending outbox events.
 */
export interface ClaimOutboxEventsInput {
    dispatcherId: string;
    batchSize: number;
}

/**
 * Represents an outbox event successfully claimed by a dispatcher.
 */
export interface ClaimedOutboxEvent {
    id: string;
    jobId: string;
    eventType: OutboxEventType;
    dedupeKey: string;
    payload: JsonValue;
    attempts: number;
    lockedBy: string;
    leaseExpiresAt: Date;
}

/**
 * Input required to mark an outbox event as successfully published.
 */
export interface MarkOutboxEventPublishedInput {
    eventId: string;
    dispatcherId: string;
}

/**
 * Input required to mark an outbox event as failed.
 */
export interface FailOutboxEventInput {
    eventId: string;
    dispatcherId: string;
    error: string;
    retryable: boolean;
    retryDelayMs: number;
}

/**
 * Result of processing an outbox event failure.
 */
export interface FailOutboxEventResult {
    status: "PENDING" | "FAILED";
}
export interface RenewOutboxLeaseInput {
    eventId: string;
    dispatcherId: string;
}
