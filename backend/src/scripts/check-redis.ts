
import redis from "../config/redis.js";
import logger from "../config/logger.js";

const checkRedis = async () => {
    try {
        await redis.ping();

        logger.info("Redis connection successful!");

        const testKey = "taskflow:connection-test";

        await redis.set(testKey, "Redis is working", "EX", 30);

        const value = await redis.get(testKey);

        logger.info({ value }, "Redis read/write test successful");
    } catch (error) {
        logger.error({ error }, "Redis connection test failed");
        process.exitCode = 1;
    } finally {
        await redis.quit();
    }
};

checkRedis();
