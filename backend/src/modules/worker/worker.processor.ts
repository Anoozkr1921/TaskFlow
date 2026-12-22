
import type { Job } from "bullmq";

import { jobQueuePayloadSchema } from "../jobs/job-queue-payload.schema.js";
import { jobRepository } from "../jobs/job.repository.js";

import type { StartedJob } from "../jobs/job.types.js";

export type PrepareJobResult =
    | {
        status: "STARTED";
        job: StartedJob;
    }
    | {
        status: "IGNORED";
        reason: "CLAIM_REJECTED";
    };

export async function prepareJobExecution(
    bullJob: Job<unknown>,
    workerId: string,
): Promise<PrepareJobResult> {
    // Step 1: Validate the incoming BullMQ message.
    const parsedPayload = jobQueuePayloadSchema.safeParse(
        bullJob.data,
    );

    if (!parsedPayload.success) {
        throw new Error(
            `Invalid BullMQ job payload: ${parsedPayload.error.message}`,
        );
    }

    const payload = parsedPayload.data;

    // Step 2: Verify that the message belongs to this queue.
    if (bullJob.queueName !== payload.queueName) {
        throw new Error(
            "BullMQ queue name does not match the job payload",
        );
    }

    // Step 3: Atomically claim and start execution in PostgreSQL.
    const startedJob = await jobRepository.claimAndStartExecution({
        jobId: payload.jobId,
        workerId,
        queueGeneration: payload.queueGeneration,
    });

    // Stale delivery, duplicate delivery, exhausted attempts,
    // or another worker already owns the job.
    if (!startedJob) {
        return {
            status: "IGNORED",
            reason: "CLAIM_REJECTED",
        };
    }

    return {
        status: "STARTED",
        job: startedJob,
    };
}
