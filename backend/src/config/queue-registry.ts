
import { Queue } from "bullmq";
import queueRedis from "./queue.js";

const queues = new Map<string, Queue>();

const QUEUE_NAME_REGEX = /^[a-zA-Z0-9_-]{1,100}$/;

export const queueRegistry = {
    getQueue(queueName: string): Queue {
        if (!QUEUE_NAME_REGEX.test(queueName)) {
            throw new Error(`Invalid queue name: ${queueName}`);
        }

        const existingQueue = queues.get(queueName);

        if (existingQueue) {
            return existingQueue;
        }

        const queue = new Queue(queueName, {
            connection: queueRedis,
        });

        queues.set(queueName, queue);

        return queue;
    },

    async closeAll(): Promise<void> {
        await Promise.all(
            Array.from(queues.values()).map((queue) => queue.close()),
        );

        queues.clear();
    },
};
