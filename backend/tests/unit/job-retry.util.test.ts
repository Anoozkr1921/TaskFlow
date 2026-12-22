
import { describe, expect, it } from "@jest/globals";

import { calculateRetryDelayMs } from "../../src/modules/jobs/job-retry.util.js";

describe("calculateRetryDelayMs", () => {
    const BASE_DELAY = 1_000;
    const MAX_DELAY = 300_000;

    it("should calculate the minimum delay when random value is zero", () => {
        const delay = calculateRetryDelayMs(
            1,
            BASE_DELAY,
            MAX_DELAY,
            () => 0,
        );

        expect(delay).toBe(0);
    });

    it("should calculate the maximum jitter delay", () => {
        const delay = calculateRetryDelayMs(
            1,
            BASE_DELAY,
            MAX_DELAY,
            () => 1 - Number.EPSILON,
        );

        expect(delay).toBe(1_000);
    });

    it("should apply exponential backoff", () => {
        const delay = calculateRetryDelayMs(
            3,
            BASE_DELAY,
            MAX_DELAY,
            () => 0.5,
        );

        expect(delay).toBe(2_000);
    });

    it("should cap the exponential delay at the configured maximum", () => {
        const delay = calculateRetryDelayMs(
            10,
            BASE_DELAY,
            MAX_DELAY,
            () => 0.5,
        );

        expect(delay).toBe(150_000);
    });

    it("should reject invalid attempt values", () => {
        expect(() =>
            calculateRetryDelayMs(0, BASE_DELAY, MAX_DELAY),
        ).toThrow("Attempt must be a positive integer");
    });

    it("should reject invalid base delay", () => {
        expect(() =>
            calculateRetryDelayMs(1, 0, MAX_DELAY),
        ).toThrow("Base retry delay must be a positive integer");
    });

    it("should reject maximum delay smaller than base delay", () => {
        expect(() =>
            calculateRetryDelayMs(1, BASE_DELAY, 500),
        ).toThrow(
            "Maximum retry delay must be greater than or equal to base retry delay",
        );
    });

    it("should reject invalid random values", () => {
        expect(() =>
            calculateRetryDelayMs(1, BASE_DELAY, MAX_DELAY, () => 1),
        ).toThrow("Random value must be between 0 and 1");
    });
});
