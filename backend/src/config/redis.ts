
import { Redis } from "ioredis";
import { env } from "./env.js";
import logger from "./logger.js";

const redis = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    retryStrategy(times) {
        if (times > 10) {
            logger.error("Redis connection failed after 10 retries");
            return null;
        }

        return Math.min(times * 500, 5000);
    },
});

redis.on("connect", () => {
    logger.info("Redis connection established");
});

redis.on("ready", () => {
    logger.info("Redis is ready to accept commands");
});

redis.on("error", (error) => {
    logger.error({ error }, "Redis connection error");
});

redis.on("close", () => {
    logger.warn("Redis connection closed");
});

export default redis;
