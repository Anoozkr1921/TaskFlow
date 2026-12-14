
import { describe, it, expect } from "@jest/globals";

import {
    registerSchema,
    loginSchema,
} from "../../src/modules/auth/auth.validator.js";

describe("Registration validation", () => {
    it("should accept valid registration data", () => {
        const result = registerSchema.safeParse({
            name: "TaskFlow User",
            email: "user@example.com",
            password: "StrongPassword123",
        });

        expect(result.success).toBe(true);
    });

    it("should normalize email to lowercase", () => {
        const result = registerSchema.safeParse({
            email: "USER@EXAMPLE.COM",
            password: "StrongPassword123",
        });

        expect(result.success).toBe(true);

        if (result.success) {
            expect(result.data.email).toBe("user@example.com");
        }
    });

    it("should reject passwords shorter than 8 characters", () => {
        const result = registerSchema.safeParse({
            email: "user@example.com",
            password: "short",
        });

        expect(result.success).toBe(false);
    });

    it("should reject passwords exceeding 72 UTF-8 bytes", () => {
        const result = registerSchema.safeParse({
            email: "user@example.com",
            password: "a".repeat(73),
        });

        expect(result.success).toBe(false);
    });

    it("should reject unexpected fields", () => {
        const result = registerSchema.safeParse({
            email: "user@example.com",
            password: "StrongPassword123",
            isAdmin: true,
        });

        expect(result.success).toBe(false);
    });
});

describe("Login validation", () => {
    it("should accept valid login credentials", () => {
        const result = loginSchema.safeParse({
            email: "user@example.com",
            password: "StrongPassword123",
        });

        expect(result.success).toBe(true);
    });

    it("should reject an empty password", () => {
        const result = loginSchema.safeParse({
            email: "user@example.com",
            password: "",
        });

        expect(result.success).toBe(false);
    });
});
