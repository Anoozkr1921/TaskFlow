import type { z } from "zod";
import type { jobQueuePayloadSchema } from "./dispatcher.schema.js";

export type JobQueuePayload = z.infer<typeof jobQueuePayloadSchema>;

export type ProcessOutboxEventResult =
    | "PUBLISHED"
    | "ACKNOWLEDGEMENT_REJECTED"
    | "FAILED"
    | "RETRY_SCHEDULED"
    | "LEASE_LOST";

export interface DispatcherBatchResult {
    claimed: number;
    published: number;
    acknowledgementRejected: number;
    retryScheduled: number;
    failed: number;
    leaseLost: number;
    processingErrors: number;
}

export type DispatcherEventResult =
    | ProcessOutboxEventResult
    | "PROCESSING_ERROR";