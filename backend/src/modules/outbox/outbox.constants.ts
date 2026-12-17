
export const OUTBOX_EVENT_TYPES = {
    JOB_QUEUED: "JOB_QUEUED",
    JOB_RETRY_QUEUED: "JOB_RETRY_QUEUED",
} as const;

export type OutboxEventType =
    (typeof OUTBOX_EVENT_TYPES)[keyof typeof OUTBOX_EVENT_TYPES];
