
import { describe, it, expect } from "@jest/globals";

describe("TaskFlow test environment", () => {
    it("should execute Jest tests successfully", () => {
        expect(1 + 1).toBe(2);
    });

    it("should recognize TaskFlow as our project", () => {
        expect("TaskFlow").toBe("TaskFlow");
    });
});
