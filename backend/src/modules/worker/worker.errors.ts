
export class PermanentJobError extends Error {
    constructor(message: string) {
        super(message);

        this.name = "PermanentJobError";

        Object.setPrototypeOf(this, new.target.prototype);
    }
}

export function isRetryableJobError(
    error: unknown,
): boolean {
    return !(error instanceof PermanentJobError);
}

export function getJobErrorMessage(
    error: unknown,
): string {
    if (error instanceof Error) {
        return error.message.trim() || error.name || "Unknown error";
    }

    if (typeof error === "string") {
        return error.trim() || "An empty error string was thrown";
    }

    return "An unknown error occurred during job execution";
}
