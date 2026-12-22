const INITIAL_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;

export function calculateDispatchRetryDelay(
    attempts: number,
    random: () => number = Math.random,
): number {
    if (!Number.isInteger(attempts) || attempts < 1) {
        throw new Error("Attempts must be a positive integer");
    }

    const exponentialDelay = Math.min(
        MAX_RETRY_DELAY_MS,
        INITIAL_RETRY_DELAY_MS * 2 ** (attempts - 1),
    );

    const randomValue = random();

    if (randomValue < 0 || randomValue >= 1) {
        throw new Error("Random value must be between 0 and 1");
    }

    return Math.floor(randomValue * exponentialDelay);
}