
import {
    rateLimit,
    ipKeyGenerator,
} from "express-rate-limit";

import { RedisStore, type RedisReply } from "rate-limit-redis";

import redis from "../config/redis.js";

interface RateLimitConfig {
    windowMs: number;
    limit: number;
    prefix: string;
    message: string;
}

const createRedisRateLimiter = ({
    windowMs,
    limit,
    prefix,
    message,
}: RateLimitConfig) => {
    return rateLimit({
        windowMs,
        limit,

        standardHeaders: true,
        legacyHeaders: false,

        keyGenerator: (req) => {
            // Isolate individual integration tests.
            if (process.env.NODE_ENV === "test") {
                const testId = req.get("X-Test-Rate-Limit-ID");

                if (testId) {
                    return `test:${testId}`;
                }
            }

            // Normal production and development behavior.
            return ipKeyGenerator(req.ip ?? "127.0.0.1");
        },

        store: new RedisStore({
            prefix,
            sendCommand: (
                command: string,
                ...args: string[]
            ) => redis.call(command, ...args) as Promise<RedisReply>,
        }),

        message: {
            success: false,
            message,
        },

        statusCode: 429,
    });
};

export const loginRateLimiter = createRedisRateLimiter({
    windowMs: 60 * 1000,
    limit: 5,
    prefix: "taskflow:rl:login:",
    message: "Too many login attempts. Please try again later.",
});

export const registerRateLimiter = createRedisRateLimiter({
    windowMs: 60 * 60 * 1000,
    limit: 5,
    prefix: "taskflow:rl:register:",
    message: "Too many registration attempts. Please try again later.",
});

export const refreshRateLimiter = createRedisRateLimiter({
    windowMs: 60 * 1000,
    limit: 10,
    prefix: "taskflow:rl:refresh:",
    message: "Too many refresh requests. Please try again later.",
});
