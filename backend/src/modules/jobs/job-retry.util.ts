
export function calculateRetryDelayMs(
    attempt: number,
    baseDelayMs: number,
    maxDelayMs: number,
    random: () => number = Math.random,
): number {
    if (!Number.isInteger(attempt) || attempt < 1) {
        throw new Error("Attempt must be a positive integer");
    }

    if (!Number.isInteger(baseDelayMs) || baseDelayMs < 1) {
        throw new Error("Base retry delay must be a positive integer");
    }

    if (!Number.isInteger(maxDelayMs) || maxDelayMs < baseDelayMs) {
        throw new Error(
            "Maximum retry delay must be greater than or equal to base retry delay",
        );
    }

    const randomValue = random();

    if (
        !Number.isFinite(randomValue) ||
        randomValue < 0 ||
        randomValue >= 1
    ) {
        throw new Error("Random value must be between 0 and 1");
    }

    const exponentialDelay = Math.min(
        maxDelayMs,
        baseDelayMs * 2 ** (attempt - 1),
    );

    return Math.floor(randomValue * (exponentialDelay + 1));
}
