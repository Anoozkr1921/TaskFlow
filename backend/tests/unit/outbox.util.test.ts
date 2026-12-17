
import { buildJobQueueDedupeKey } from "../../src/modules/outbox/outbox.util.js";
import { describe, expect, it } from "@jest/globals";

describe("buildJobQueueDedupeKey()", () => {
    it("should generate a dedupe key for the first queue generation", () => {
        expect(
            buildJobQueueDedupeKey("job-123", 1),
        ).toBe("job:job-123:queue:1");
    });

    it("should generate different keys for different queue generations", () => {
        const firstGeneration = buildJobQueueDedupeKey("job-123", 1);
        const secondGeneration = buildJobQueueDedupeKey("job-123", 2);

        expect(firstGeneration).not.toBe(secondGeneration);
    });

    it("should generate different keys for different jobs", () => {
        const firstJob = buildJobQueueDedupeKey("job-123", 1);
        const secondJob = buildJobQueueDedupeKey("job-456", 1);

        expect(firstJob).not.toBe(secondJob);
    });

    it("should support later queue generations", () => {
        expect(
            buildJobQueueDedupeKey("job-123", 3),
        ).toBe("job:job-123:queue:3");
    });

    it("should reject an empty job ID", () => {
        expect(() => buildJobQueueDedupeKey("", 1)).toThrow(
            "Job ID cannot be empty",
        );
    });

    it("should reject whitespace-only job IDs", () => {
        expect(() => buildJobQueueDedupeKey("   ", 1)).toThrow(
            "Job ID cannot be empty",
        );
    });

    it("should reject zero or negative queue generations", () => {
        expect(() => buildJobQueueDedupeKey("job-123", 0)).toThrow(
            "Queue generation must be a positive integer",
        );
        expect(() => buildJobQueueDedupeKey("job-123", -1)).toThrow(
            "Queue generation must be a positive integer",
        );
    });

    it("should reject non-integer queue generations", () => {
        expect(() => buildJobQueueDedupeKey("job-123", 1.5)).toThrow(
            "Queue generation must be a positive integer",
        );
    });
});
