import { Queue } from "bullmq";

import queueRedis from "../config/queue.js";

const queue = new Queue("default", {
    connection: queueRedis,
});

async function main(): Promise<void> {
    const jobId = "ba3966d7-8576-4dd7-8a9d-7036e67bfc8f";

    try {
        const job = await queue.getJob(jobId);

        if (!job) {
            console.log("BullMQ job not found");
            return;
        }

        console.log("========== BULLMQ JOB ==========");
        console.log({
            id: job.id,
            name: job.name,
            data: job.data,
            state: await job.getState(),
            attemptsMade: job.attemptsMade,
        });
    } finally {
        await queue.close();
        await queueRedis.quit();
    }
}

main().catch((error: unknown) => {
    console.error("Failed to inspect BullMQ job:", error);
    process.exitCode = 1;
});