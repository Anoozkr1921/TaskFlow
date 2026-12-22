
import { Redis } from "ioredis";
import { env } from "./env.js";
import logger from "./logger.js";

const queueRedis = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    retryStrategy(times) {
        if (times > 10) {
            logger.error("BullMQ Redis connection failed after 10 retries");
            return null;
        }

        return Math.min(times * 500, 5000);
    },
});

queueRedis.on("connect", () => {
    logger.info("BullMQ Redis connection established");
});

queueRedis.on("ready", () => {
    logger.info("BullMQ Redis is ready to accept commands");
});

queueRedis.on("error", (error) => {
    logger.error({ error }, "BullMQ Redis connection error");
});

queueRedis.on("close", () => {
    logger.warn("BullMQ Redis connection closed");
});

export default queueRedis;
