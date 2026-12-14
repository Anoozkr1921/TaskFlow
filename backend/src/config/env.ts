
import "dotenv/config";

import { z } from "zod";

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

    PORT: z.coerce.number().int().positive().default(5000),

    FRONTEND_URL: z.string().url(),

    DATABASE_URL: z.string().min(1),
    DATABASE_URL_UNPOOLED: z.string().min(1),

    JWT_ACCESS_SECRET: z.string().min(64),
    JWT_REFRESH_SECRET: z.string().min(64),

    JWT_ACCESS_EXPIRES_IN: z.string().default("15m"),
    JWT_REFRESH_EXPIRES_IN: z.string().default("7d"),

    REFRESH_TOKEN_ENCRYPTION_KEY: encryptionKeySchema,

    REDIS_URL: z.string().url(),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
    console.error(
        "Invalid environment configuration:",
        z.treeifyError(parsedEnv.error)
    );

    process.exit(1);
}

export const env = parsedEnv.data;
