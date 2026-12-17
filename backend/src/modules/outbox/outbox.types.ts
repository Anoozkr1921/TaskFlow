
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
