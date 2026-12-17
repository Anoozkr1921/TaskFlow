import { JobStatus } from "../../generated/prisma/enums.js";

/**
 * Defines every permitted transition between job states.
 *
 * The database status is the source of truth.
 * This map defines the business rules enforced by TaskFlow.
 */
const allowedTransitions: Record<JobStatus, readonly JobStatus[]> = {
    [JobStatus.PENDING]: [
        JobStatus.QUEUED,
        JobStatus.SCHEDULED,
        JobStatus.CANCELLED,
    ],

    [JobStatus.SCHEDULED]: [
        JobStatus.QUEUED,
        JobStatus.CANCELLED,
    ],

    [JobStatus.QUEUED]: [
        JobStatus.PROCESSING,
        JobStatus.CANCELLED,
    ],

    [JobStatus.PROCESSING]: [
        JobStatus.COMPLETED,
        JobStatus.RETRYING,
        JobStatus.FAILED,
        JobStatus.DEAD_LETTER,
        JobStatus.CANCELLED,
    ],

    [JobStatus.RETRYING]: [
        JobStatus.QUEUED,
        JobStatus.CANCELLED,
    ],

    [JobStatus.COMPLETED]: [],
    [JobStatus.FAILED]: [],
    [JobStatus.DEAD_LETTER]: [],
    [JobStatus.CANCELLED]: [],
};

/**
 * States from which no further transitions are allowed.
 */
const terminalStates = new Set<JobStatus>([
    JobStatus.COMPLETED,
    JobStatus.FAILED,
    JobStatus.DEAD_LETTER,
    JobStatus.CANCELLED,
]);

/**
 * Checks whether a transition between two job states is permitted.
 */
export function canTransition(
    currentStatus: JobStatus,
    nextStatus: JobStatus,
): boolean {
    return allowedTransitions[currentStatus].includes(nextStatus);
}

/**
 * Checks whether a job has reached a terminal state.
 */
export function isTerminalStatus(status: JobStatus): boolean {
    return terminalStates.has(status);
}