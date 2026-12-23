import { describe, expect, it } from "@jest/globals";

import { jwtDurationSchema } from "../../src/config/jwt-duration.schema.js";

describe("JWT Duration Schema", () => {
    describe("valid durations", () => {
        it.each(["1s", "15m", "2h", "7d"])(
            "should accept %s",
            (duration) => {
                expect(jwtDurationSchema.safeParse(duration).success).toBe(true);
            },
        );
    });

    describe("invalid durations", () => {
        it.each([
            "0s",
            "-1h",
            "15",
            "2w",
            "1.5h",
            "abc",
            "999999999999999999999d",
        ])("should reject %s", (duration) => {
            expect(jwtDurationSchema.safeParse(duration).success).toBe(false);
        });
    });
});