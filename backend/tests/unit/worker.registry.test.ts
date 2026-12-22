
import { beforeEach, describe, expect, it } from "@jest/globals";

import type { JobHandler } from "../../src/modules/worker/worker.types.js";
import { workerRegistry } from "../../src/modules/worker/worker.registry.js";

describe("Worker Registry", () => {
    let handler: JobHandler;

    beforeEach(() => {
        handler = async () => ({ success: true });
    });

    it("should register and retrieve a handler", () => {
        const type = `REGISTER_TEST_${crypto.randomUUID()}`;

        workerRegistry.registerHandler(type, handler);

        expect(workerRegistry.getHandler(type)).toBe(handler);
    });

    it("should detect an existing handler", () => {
        const type = `HAS_TEST_${crypto.randomUUID()}`;

        workerRegistry.registerHandler(type, handler);

        expect(workerRegistry.hasHandler(type)).toBe(true);
    });

    it("should reject duplicate handler registrations", () => {
        const type = `DUPLICATE_TEST_${crypto.randomUUID()}`;

        workerRegistry.registerHandler(type, handler);

        expect(() => {
            workerRegistry.registerHandler(type, handler);
        }).toThrow(`Handler already registered for job type: ${type}`);
    });

    it("should reject an empty handler type", () => {
        expect(() => {
            workerRegistry.registerHandler("", handler);
        }).toThrow("Handler type cannot be empty");
    });

    it("should reject a whitespace-only handler type", () => {
        expect(() => {
            workerRegistry.registerHandler("   ", handler);
        }).toThrow("Handler type cannot be empty");
    });

    it("should normalize whitespace during registration and lookup", () => {
        const type = `NORMALIZE_TEST_${crypto.randomUUID()}`;

        workerRegistry.registerHandler(`  ${type}  `, handler);

        expect(workerRegistry.getHandler(type)).toBe(handler);
        expect(workerRegistry.hasHandler(`  ${type}  `)).toBe(true);
    });

    it("should preserve case sensitivity", () => {
        const type = `CASE_TEST_${crypto.randomUUID()}`;

        workerRegistry.registerHandler(type, handler);

        expect(workerRegistry.getHandler(type.toLowerCase())).toBeUndefined();
        expect(workerRegistry.hasHandler(type.toLowerCase())).toBe(false);
    });

    it("should return undefined for an unknown handler type", () => {
        expect(
            workerRegistry.getHandler(`UNKNOWN_${crypto.randomUUID()}`),
        ).toBeUndefined();
    });
});
