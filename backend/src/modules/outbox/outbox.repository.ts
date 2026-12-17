import type { Prisma } from "../../generated/prisma/client.js";

import type { CreateOutboxEventInput } from "./outbox.types.js";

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
};