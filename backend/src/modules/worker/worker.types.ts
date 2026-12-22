import type { JsonValue } from "../../utils/json.util.js";


export interface JobHandlerContext {
    jobId: string;
    workerId: string;
    executionGeneration: number;
    attempt: number;
    signal: AbortSignal;
}


export type JobHandler = (
    payload: JsonValue,
    context: JobHandlerContext,
) => Promise<JsonValue>;