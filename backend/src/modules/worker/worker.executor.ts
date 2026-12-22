
import { z } from "zod";

import type { StartedJob } from "../jobs/job.types.js";
import { PermanentJobError } from "./worker.errors.js";
import { workerRegistry } from "./worker.registry.js";
import type { JobHandlerContext } from "./worker.types.js";

const jsonSchema = z.json();

export async function executeJobHandler(
    job: StartedJob,
    signal: AbortSignal,
): Promise<z.infer<typeof jsonSchema>> {
    // 1. Find the registered handler.
    const handler = workerRegistry.getHandler(job.type);

    if (!handler) {
        throw new PermanentJobError(
            `No handler registered for job type: ${job.type}`,
        );
    }

    // 2. Validate the database payload.
    const parsedPayload = jsonSchema.safeParse(job.payload);

    if (!parsedPayload.success) {
        throw new PermanentJobError(
            `Invalid job payload: ${parsedPayload.error.message}`,
        );
    }

    // 3. Do not start business logic if execution was already aborted.
    if (signal.aborted) {
        throw signal.reason ?? new Error("Job execution was aborted");
    }

    // 4. Construct the execution context.
    const context: JobHandlerContext = {
        jobId: job.jobId,
        workerId: job.workerId,
        executionGeneration: job.executionGeneration,
        attempt: job.attempts,
        signal,
    };

    // 5. Execute the business handler.
    const result = await handler(
        parsedPayload.data,
        context,
    );

    // 6. Do not accept a result after cancellation.
    if (signal.aborted) {
        throw signal.reason ?? new Error("Job execution was aborted");
    }

    // 7. Validate the handler's returned result.
    const parsedResult = jsonSchema.safeParse(result);

    if (!parsedResult.success) {
        throw new PermanentJobError(
            `Handler returned an invalid JSON result: ${parsedResult.error.message}`,
        );
    }

    return parsedResult.data;
}
