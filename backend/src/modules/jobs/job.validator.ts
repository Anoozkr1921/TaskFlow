import { z } from "zod";

export const jobIdSchema = z.string().uuid("Invalid job ID");