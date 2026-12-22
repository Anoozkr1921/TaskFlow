
import { z } from "zod";

export const jobQueuePayloadSchema = z.object({
    jobId: z.string().uuid(),
    type: z.string().trim().min(1).max(100),
    queueName: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
    payload: z.json(),
    queueGeneration: z.number().int().positive(),
}).strict();

export type JobQueuePayload = z.infer<
    typeof jobQueuePayloadSchema
>;
