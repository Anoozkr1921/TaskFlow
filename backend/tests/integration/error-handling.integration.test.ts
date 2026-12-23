
import {
    afterAll,
    describe,
    expect,
    it,
} from "@jest/globals";
import request from "supertest";

import app from "../../src/app.js";
import redis from "../../src/config/redis.js";

describe("Global Error Handler Integration Tests", () => {
    afterAll(async () => {
        if (redis.status !== "end") {
            await redis.quit();
        }
    });

    describe("Malformed JSON", () => {
        it("should return 400 for malformed JSON", async () => {
            const response = await request(app)
                .post("/api/v1/auth/login")
                .set("Content-Type", "application/json")
                .send('{"email":');

            expect(response.status).toBe(400);
            expect(response.body).toEqual({
                success: false,
                message: "Invalid JSON payload",
            });
        });
    });

    describe("Request body size", () => {
        it("should return 413 when JSON exceeds the 10 KB limit", async () => {
            const oversizedPayload = JSON.stringify({
                data: "x".repeat(11 * 1024),
            });

            const response = await request(app)
                .post("/api/v1/auth/login")
                .set("Content-Type", "application/json")
                .send(oversizedPayload);

            expect(response.status).toBe(413);
            expect(response.body).toEqual({
                success: false,
                message: "Request body too large",
            });
        });
    });

    describe("Unsupported content encoding", () => {
        it("should return 415 for unsupported content encoding", async () => {
            const response = await request(app)
                .post("/api/v1/auth/login")
                .set("Content-Type", "application/json")
                .set("Content-Encoding", "compress")
                .send('{"email":"test@example.com"}');

            expect(response.status).toBe(415);
            expect(response.body).toEqual({
                success: false,
                message: "Unsupported content encoding",
            });
        });
    });

    describe("Valid JSON", () => {
        it("should pass valid JSON to the route validator", async () => {
            const response = await request(app)
                .post("/api/v1/auth/login")
                .send({
                    email: "invalid-email",
                    password: "x",
                });

            expect(response.status).toBe(400);
            expect(response.body.success).toBe(false);
            expect(response.body.message).toBe("Validation failed");
            expect(response.body.errors).toBeDefined();
        });
    });

    describe("Unknown routes", () => {
        it("should return 404 instead of 500", async () => {
            const response = await request(app)
                .get("/api/v1/this-route-does-not-exist");

            expect(response.status).toBe(404);
            expect(response.body).toEqual({
                success: false,
                message: "Route not found",
            });
        });
    });
});
