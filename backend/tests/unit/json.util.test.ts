
import { describe, expect, it } from "@jest/globals";
import {
    serializeJson,
    type JsonValue,
} from "../../src/utils/json.util.js";

describe("JSON Utility", () => {
    describe("serializeJson()", () => {
        it("should serialize a valid nested JSON object", () => {
            const value: JsonValue = {
                name: "TaskFlow",
                active: true,
                attempts: 3,
                metadata: {
                    tags: ["backend", "jobs"],
                },
            };

            expect(serializeJson(value)).toBe(
                JSON.stringify(value),
            );
        });

        it("should serialize null", () => {
            expect(serializeJson(null)).toBe("null");
        });

        it("should serialize arrays", () => {
            expect(serializeJson([1, "hello", true])).toBe(
                '[1,"hello",true]',
            );
        });

        it("should reject NaN", () => {
            expect(() =>
                serializeJson(NaN),
            ).toThrow("JSON cannot contain NaN or Infinity");
        });

        it("should reject Infinity", () => {
            expect(() =>
                serializeJson(Infinity),
            ).toThrow("JSON cannot contain NaN or Infinity");
        });

        it("should reject unsupported values", () => {
            expect(() =>
                serializeJson(undefined as unknown as JsonValue),
            ).toThrow("Unsupported JSON value: undefined");

            expect(() =>
                serializeJson(
                    BigInt(10) as unknown as JsonValue,
                ),
            ).toThrow("Unsupported JSON value: bigint");
        });

        it("should reject Date objects", () => {
            expect(() =>
                serializeJson(
                    new Date() as unknown as JsonValue,
                ),
            ).toThrow(
                "Only plain objects and arrays are valid JSON",
            );
        });

        it("should reject circular references", () => {
            const circular: { self?: unknown } = {};
            circular.self = circular;

            expect(() =>
                serializeJson(
                    circular as JsonValue,
                ),
            ).toThrow("Circular references are not valid JSON");
        });

        it("should allow shared references that are not circular", () => {
            const shared = { value: 10 };

            const value: JsonValue = {
                first: shared,
                second: shared,
            };

            expect(serializeJson(value)).toBe(
                '{"first":{"value":10},"second":{"value":10}}',
            );
        });
    });
});
