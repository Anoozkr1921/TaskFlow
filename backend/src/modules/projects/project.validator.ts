
import { z } from "zod";

const PROJECT_STATUSES = [
    "ACTIVE",
    "COMPLETED",
    "ARCHIVED",
] as const;

/**
 * Validates a UUID project ID.
 */
export const projectIdSchema = z.string().uuid("Invalid project ID");

/**
 * Validates a real calendar date in YYYY-MM-DD format.
 *
 * The round-trip check rejects impossible dates such as
 * 2026-02-30 and accepts valid leap days.
 */
const calendarDateSchema = z
    .string()
    .regex(
        /^\d{4}-\d{2}-\d{2}$/,
        "Date must use YYYY-MM-DD format",
    )
    .refine((value) => {
        const date = new Date(`${value}T00:00:00.000Z`);

        return (
            !Number.isNaN(date.getTime()) &&
            date.toISOString().slice(0, 10) === value
        );
    }, "Invalid calendar date")
    .transform((value) => new Date(`${value}T00:00:00.000Z`));

const optionalNullableDateSchema = calendarDateSchema
    .nullable()
    .optional();

/**
 * Creates a project.
 */
export const createProjectSchema = z
    .object({
        name: z.string().trim().min(1).max(150),
        description: z.string().nullable().optional(),
        status: z.enum(PROJECT_STATUSES).optional(),
        startDate: optionalNullableDateSchema,
        dueDate: optionalNullableDateSchema,
    })
    .strict();

/**
 * Partially updates a project.
 */
export const updateProjectSchema = z
    .object({
        name: z.string().trim().min(1).max(150).optional(),
        description: z.string().nullable().optional(),
        status: z.enum(PROJECT_STATUSES).optional(),
        startDate: optionalNullableDateSchema,
        dueDate: optionalNullableDateSchema,
    })
    .strict()
    .refine(
        (data) => Object.keys(data).length > 0,
        "At least one project field must be provided",
    );

/**
 * Lists projects with optional pagination and status filtering.
 */
export const listProjectsQuerySchema = z
    .object({
        page: z
            .string()
            .regex(/^[1-9]\d*$/, "Page must be a positive integer")
            .transform(Number)
            .optional(),

        limit: z
            .string()
            .regex(/^[1-9]\d*$/, "Limit must be a positive integer")
            .transform(Number)
            .optional(),

        status: z.enum(PROJECT_STATUSES).optional(),
    })
    .strict();
