
import { z } from "zod";

const passwordByteLimit = (message: string) =>
    z.string().refine(
        (value) => Buffer.byteLength(value, "utf8") <= 72,
        { message }
    );

export const registerSchema = z
    .object({
        name: z
            .string()
            .trim()
            .min(2, "Name must contain at least 2 characters")
            .max(100, "Name cannot exceed 100 characters")
            .optional(),

        email: z
            .string()
            .trim()
            .email("Invalid email address")
            .max(255, "Email cannot exceed 255 characters")
            .transform((value) => value.toLowerCase()),

        password: z
            .string()
            .min(8, "Password must contain at least 8 characters")
            .pipe(
                passwordByteLimit(
                    "Password cannot exceed 72 UTF-8 bytes"
                )
            ),
    })
    .strict();

export const loginSchema = z
    .object({
        email: z
            .string()
            .trim()
            .email("Invalid email address")
            .max(255, "Email cannot exceed 255 characters")
            .transform((value) => value.toLowerCase()),

        password: z
            .string()
            .min(1, "Invalid credentials")
            .pipe(passwordByteLimit("Invalid credentials")),
    })
    .strict();

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
