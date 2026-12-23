
import "dotenv/config";

import { z } from "zod";
import { jwtDurationSchema } from "./jwt-duration.schema.js";

const encryptionKeySchema = z
    .string()
    .length(64, "REFRESH_TOKEN_ENCRYPTION_KEY must be exactly 64 hexadecimal characters")
    .regex(
        /^[0-9a-fA-F]{64}$/,
        "REFRESH_TOKEN_ENCRYPTION_KEY must contain only hexadecimal characters"
    )
    .refine(
        (value) => Buffer.from(value, "hex").length === 32,
        "REFRESH_TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes"
    );
const envSchema = z.object({
    NODE_ENV: z
        .enum(["development", "production", "test"])
        .default("development"),

    SCHEDULER_POLL_INTERVAL_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(5_000),

    SCHEDULER_BATCH_SIZE: z.coerce
        .number()
        .int()
        .positive()
        .default(50),

    SCHEDULER_SHUTDOWN_TIMEOUT_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(10_000),

    // Outbox Dispatcher Configuration
    OUTBOX_POLL_INTERVAL_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(5_000),

    OUTBOX_BATCH_SIZE: z.coerce
        .number()
        .int()
        .positive()
        .default(50),

    OUTBOX_LEASE_DURATION_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(30_000),

    OUTBOX_MAX_ATTEMPTS: z.coerce
        .number()
        .int()
        .positive()
        .default(5),

    OUTBOX_DISPATCH_CONCURRENCY: z.coerce
        .number()
        .int()
        .positive()
        .max(100)
        .default(10),
    OUTBOX_LEASE_RENEW_INTERVAL_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(10_000),

    DISPATCHER_SHUTDOWN_TIMEOUT_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(30_000),

    WORKER_QUEUE_NAME: z
        .string()
        .trim()
        .min(1)
        .max(100)
        .regex(/^[a-zA-Z0-9_-]+$/)
        .default("default"),

    WORKER_CONCURRENCY: z.coerce
        .number()
        .int()
        .positive()
        .max(100)
        .default(5),

    WORKER_SHUTDOWN_TIMEOUT_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(30_000),

    JOB_RETRY_BASE_DELAY_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(1_000),

    JOB_RETRY_MAX_DELAY_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(300_000),

    PORT: z.coerce
        .number()
        .int()
        .min(1)
        .max(65_535)
        .default(5000),

    API_SHUTDOWN_TIMEOUT_MS: z.coerce
        .number()
        .int()
        .positive()
        .default(30_000),

    FRONTEND_URL: z.string().url(),

    DATABASE_URL: z.string().min(1),
    DATABASE_URL_UNPOOLED: z.string().min(1),

    JWT_ACCESS_SECRET: z.string().min(64),
    JWT_REFRESH_SECRET: z.string().min(64),

    JWT_ACCESS_EXPIRES_IN: jwtDurationSchema.default("15m"),
    JWT_REFRESH_EXPIRES_IN: jwtDurationSchema.default("7d"),

    REFRESH_TOKEN_ENCRYPTION_KEY: encryptionKeySchema,

    REDIS_URL: z.string().url(),

    JOB_LEASE_DURATION_MS: z.coerce.number().int().positive().default(30_000),

    JOB_LEASE_RENEW_INTERVAL_MS: z.coerce.number().int().positive().default(10_000),
})
    .refine(
        (values) =>
            values.JOB_LEASE_RENEW_INTERVAL_MS <
            values.JOB_LEASE_DURATION_MS,
        {
            message: "Lease renewal interval must be shorter than lease duration",
            path: ["JOB_LEASE_RENEW_INTERVAL_MS"],
        }
    )
    .refine(
        (values) =>
            values.JOB_RETRY_MAX_DELAY_MS >=
            values.JOB_RETRY_BASE_DELAY_MS,
        {
            message: "Maximum retry delay must be greater than or equal to base retry delay",
            path: ["JOB_RETRY_MAX_DELAY_MS"],
        }
    );


const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
    console.error(
        "Invalid environment configuration:",
        z.treeifyError(parsedEnv.error)
    );

    process.exit(1);
}

export const env = parsedEnv.data;
