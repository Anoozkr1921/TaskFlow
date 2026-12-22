
import { describe, expect, it } from "@jest/globals";

import {
    PermanentJobError,
    getJobErrorMessage,
    isRetryableJobError,
} from "../../src/modules/worker/worker.errors.js";

describe("Worker Errors", () => {
    describe("PermanentJobError", () => {
        it("should create an instance of Error", () => {
            const error = new PermanentJobError("Invalid job payload");

            expect(error).toBeInstanceOf(Error);
            expect(error).toBeInstanceOf(PermanentJobError);
        });

        it("should have the correct error name and message", () => {
            const error = new PermanentJobError("Invalid job payload");

            expect(error.name).toBe("PermanentJobError");
            expect(error.message).toBe("Invalid job payload");
        });
    });

    describe("isRetryableJobError", () => {
        it("should classify PermanentJobError as non-retryable", () => {
            const error = new PermanentJobError("Invalid job payload");

            expect(isRetryableJobError(error)).toBe(false);
        });

        it("should classify ordinary Error as retryable", () => {
            const error = new Error("Database connection failed");

            expect(isRetryableJobError(error)).toBe(true);
        });

        it("should classify unknown thrown values as retryable", () => {
            expect(isRetryableJobError("Something failed")).toBe(true);
            expect(isRetryableJobError(null)).toBe(true);
            expect(isRetryableJobError(undefined)).toBe(true);
            expect(isRetryableJobError({ code: "UNKNOWN" })).toBe(true);
        });
    });

    describe("getJobErrorMessage", () => {
        it("should extract the message from an Error", () => {
            const error = new Error("Database connection failed");

            expect(getJobErrorMessage(error)).toBe(
                "Database connection failed",
            );
        });

        it("should extract the message from a string", () => {
            expect(
                getJobErrorMessage("External service unavailable"),
            ).toBe("External service unavailable");
        });

        it("should handle an Error with an empty message", () => {
            const error = new Error("");

            expect(getJobErrorMessage(error)).toBe("Error");
        });

        it("should handle an Error with whitespace-only message", () => {
            const error = new Error("   ");

            expect(getJobErrorMessage(error)).toBe("Error");
        });

        it("should handle an empty error string", () => {
            expect(getJobErrorMessage("")).toBe(
                "An empty error string was thrown",
            );
        });

        it("should handle a whitespace-only error string", () => {
            expect(getJobErrorMessage("   ")).toBe(
                "An empty error string was thrown",
            );
        });

        it("should return a fallback message for unknown values", () => {
            expect(getJobErrorMessage(null)).toBe(
                "An unknown error occurred during job execution",
            );

            expect(getJobErrorMessage(undefined)).toBe(
                "An unknown error occurred during job execution",
            );

            expect(getJobErrorMessage({ code: "UNKNOWN" })).toBe(
                "An unknown error occurred during job execution",
            );
        });

    });
});
