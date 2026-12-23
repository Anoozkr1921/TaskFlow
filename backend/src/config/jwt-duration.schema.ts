import { z } from "zod";

const durationPattern = /^([1-9]\d*)(s|m|h|d)$/;

const millisecondsPerUnit = {
    s: 1_000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
} as const;

export const jwtDurationSchema = z
    .string()
    .regex(
        durationPattern,
        "JWT expiry must be a positive integer followed by s, m, h, or d",
    )
    .refine(
        (duration) => {
            const match = durationPattern.exec(duration);

            if (!match) {
                return false;
            }

            const amount = Number(match[1]);
            const unit = match[2] as keyof typeof millisecondsPerUnit;
            const milliseconds = amount * millisecondsPerUnit[unit];

            const expiryTimestamp = Date.now() + milliseconds;

            return (
                Number.isSafeInteger(milliseconds) &&
                Number.isFinite(expiryTimestamp) &&
                expiryTimestamp <= 8_640_000_000_000_000
            );
        },
        "JWT expiry duration is too large",
    );