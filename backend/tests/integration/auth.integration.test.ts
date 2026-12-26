
/// <reference path="../../src/types/express.d.ts" />
const AUTH_TEST_PREFIX = "integration-auth-";
import { randomUUID } from "node:crypto";
import {
    describe,
    it,
    expect,
    beforeAll,
    afterAll,
    jest,
} from "@jest/globals";
import request from "supertest";

import app from "../../src/app.js";
import { prisma } from "../../src/config/database.js";
import redis from "../../src/config/redis.js";
import { sessionService } from "../../src/modules/auth/session.service.js";
import { cleanupTestDatabase, createTestEmail } from "../helpers/test-db.js";

const createRateLimitTestId = (): string => randomUUID();

function findRefreshCookieHeader(
    setCookieHeader: string | string[] | undefined
): string | undefined {
    const cookies = Array.isArray(setCookieHeader)
        ? setCookieHeader
        : [setCookieHeader];

    return cookies.find(
        (cookie): cookie is string =>
            typeof cookie === "string" &&
            cookie.startsWith("taskflow_refresh_token=")
    );
}

function extractRefreshCookie(
    setCookieHeader: string | string[] | undefined
): string {
    const refreshCookie = findRefreshCookieHeader(setCookieHeader);

    if (!refreshCookie) {
        throw new Error("Refresh token cookie was not found");
    }

    return refreshCookie.split(";")[0];
}

jest.setTimeout(60000);

describe("Auth integration tests", () => {
    beforeAll(async () => {
        if (process.env.NODE_ENV !== "test") {
            throw new Error("Integration tests must use NODE_ENV=test");
        }

        await prisma.$connect();
        await cleanupTestDatabase();
    }, 30000);

    afterAll(async () => {
        try {
            await cleanupTestDatabase();
        } finally {
            try {
                await prisma.$disconnect();
            } finally {
                await redis.quit();
            }
        }
    }, 30_000);

    describe("POST /api/v1/auth/register", () => {
        it("should register a new user successfully", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);

            const response = await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Test User",
                    email,
                    password: "StrongPassword123!",
                });

            expect(response.status).toBe(201);
            expect(response.body.success).toBe(true);
            expect(response.body.data.user.email).toBe(email);
            expect(response.body.data.user.passwordHash).toBeUndefined();

            const user = await prisma.user.findUnique({
                where: { email },
                include: {
                    workspace: true,
                },
            });

            expect(user).not.toBeNull();
            expect(user!.workspace).not.toBeNull();
            expect(user!.workspace!.name).toBe("Personal");
            expect(user!.workspace!.ownerId).toBe(user!.id);
        });
        it("should roll back user creation when workspace creation fails", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);

            // Install a temporary PostgreSQL trigger that forces workspace
            // insertion to fail.
            await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION public.test_fail_workspace_insert()
        RETURNS TRIGGER AS $$
        BEGIN
            RAISE EXCEPTION 'Forced workspace insertion failure';
        END;
        $$ LANGUAGE plpgsql;
    `);

            await prisma.$executeRawUnsafe(`
        CREATE TRIGGER test_fail_workspace_insert_trigger
        BEFORE INSERT ON public.workspaces
        FOR EACH ROW
        EXECUTE FUNCTION public.test_fail_workspace_insert();
    `);

            try {
                const response = await request(app)
                    .post("/api/v1/auth/register")
                    .set("X-Test-Rate-Limit-ID", rateLimitId)
                    .send({
                        name: "Atomicity Test User",
                        email,
                        password: "StrongPassword123!",
                    });

                expect(response.status).toBe(500);

                // The user insert must have rolled back with the failed
                // workspace insert.
                const user = await prisma.user.findUnique({
                    where: { email },
                });

                expect(user).toBeNull();

                const workspace = await prisma.workspace.findFirst({
                    where: {
                        owner: {
                            email,
                        },
                    },
                });

                expect(workspace).toBeNull();
            } finally {
                // Always remove the temporary database trigger.
                await prisma.$executeRawUnsafe(`
            DROP TRIGGER IF EXISTS
            test_fail_workspace_insert_trigger
            ON public.workspaces;
        `);

                await prisma.$executeRawUnsafe(`
            DROP FUNCTION IF EXISTS
            public.test_fail_workspace_insert();
        `);
            }
        }, 30000);

        it("should reject duplicate email registration", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);

            const userData = {
                name: "Duplicate User",
                email,
                password: "StrongPassword123!",
            };

            const firstResponse = await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send(userData);

            expect(firstResponse.status).toBe(201);

            const secondResponse = await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send(userData);

            expect(secondResponse.status).toBe(409);
            expect(secondResponse.body.success).toBe(false);
        });

        it("should reject an invalid email address", async () => {
            const rateLimitId = createRateLimitTestId();

            const response = await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Test User",
                    email: "invalid-email",
                    password: "StrongPassword123!",
                });

            expect(response.status).toBe(400);
        });

        it("should reject a password shorter than the minimum length", async () => {
            const rateLimitId = createRateLimitTestId();

            const response = await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Test User",
                    email: createTestEmail(),
                    password: "short",
                });

            expect(response.status).toBe(400);
        });
    });

    describe("POST /api/v1/auth/login", () => {
        it("should log in successfully and create a refresh-token session", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);
            const password = "StrongPassword123!";

            await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Login User",
                    email,
                    password,
                });

            const response = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            expect(response.status).toBe(200);
            expect(response.body.success).toBe(true);
            expect(response.body.data.accessToken).toBeDefined();
            expect(response.body.data.user.email).toBe(email);

            const refreshCookie = extractRefreshCookie(
                response.headers["set-cookie"]
            );

            expect(refreshCookie).toContain("taskflow_refresh_token=");

            const user = await prisma.user.findUnique({
                where: { email },
            });

            expect(user).not.toBeNull();

            const refreshTokens = await prisma.refreshToken.findMany({
                where: { userId: user!.id },
            });

            expect(refreshTokens).toHaveLength(1);
            expect(refreshTokens[0].tokenHash).toBeDefined();
            expect(refreshTokens[0].tokenHash).not.toBe(
                refreshCookie.split("=")[1]
            );
        }, 30000);

        it("should reject an incorrect password", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);

            await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Login User",
                    email,
                    password: "StrongPassword123!",
                });

            const response = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    email,
                    password: "WrongPassword123!",
                });

            expect(response.status).toBe(401);
            expect(response.body.success).toBe(false);
        });
        it.each(["SUSPENDED", "DEACTIVATED"] as const)(
            "should reject login for a %s account",
            async (status) => {
                const rateLimitId = createRateLimitTestId();
                const email = createTestEmail(AUTH_TEST_PREFIX);
                const password = "StrongPassword123!";

                await request(app)
                    .post("/api/v1/auth/register")
                    .set("X-Test-Rate-Limit-ID", rateLimitId)
                    .send({
                        name: "Inactive Login User",
                        email,
                        password,
                    });

                await prisma.user.update({
                    where: { email },
                    data: { status },
                });

                const response = await request(app)
                    .post("/api/v1/auth/login")
                    .set("X-Test-Rate-Limit-ID", rateLimitId)
                    .send({ email, password });

                expect(response.status).toBe(403);
                expect(response.body.success).toBe(false);

                const user = await prisma.user.findUnique({
                    where: { email },
                });

                const refreshTokens = await prisma.refreshToken.findMany({
                    where: { userId: user!.id },
                });

                expect(refreshTokens).toHaveLength(0);
            },
            30000
        );
        it("should reject login for an unregistered email", async () => {
            const rateLimitId = createRateLimitTestId();

            const response = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    email: createTestEmail(AUTH_TEST_PREFIX),
                    password: "StrongPassword123!",
                });

            expect(response.status).toBe(401);
        });
        it("should reject session creation when account suspension holds the user-row lock first", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);
            const password = "StrongPassword123!";

            await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Concurrent Suspension User",
                    email,
                    password,
                });

            const user = await prisma.user.findUnique({
                where: { email },
            });

            expect(user).not.toBeNull();

            let signalLockAcquired!: () => void;
            let releaseTransaction!: () => void;

            const lockAcquired = new Promise<void>((resolve) => {
                signalLockAcquired = resolve;
            });

            const transactionGate = new Promise<void>((resolve) => {
                releaseTransaction = resolve;
            });

            const suspensionTransaction = prisma.$transaction(
                async (tx) => {
                    await tx.$queryRaw`
                SELECT id
                FROM users
                WHERE id = ${user!.id}::uuid
                FOR UPDATE
            `;

                    signalLockAcquired();

                    // Keep the user-row lock until the test releases it.
                    await transactionGate;

                    await tx.user.update({
                        where: { id: user!.id },
                        data: { status: "SUSPENDED" },
                    });
                },
                {
                    maxWait: 10000,
                    timeout: 20000,
                }
            );

            try {
                // Ensure Transaction A owns the lock before starting session creation.
                await lockAcquired;

                const sessionPromise = sessionService.createSession(
                    user!.id,
                    user!.role,
                    user!.tokenVersion
                );

                const rejection = expect(sessionPromise).rejects.toThrow(
                    "Your account is not active"
                );

                // Suspension updates the account before releasing the lock.
                releaseTransaction();

                await suspensionTransaction;
                await rejection;

                const refreshTokens = await prisma.refreshToken.findMany({
                    where: { userId: user!.id },
                });

                expect(refreshTokens).toHaveLength(0);

                const updatedUser = await prisma.user.findUnique({
                    where: { id: user!.id },
                });

                expect(updatedUser!.status).toBe("SUSPENDED");
            } finally {
                // Prevent a hanging transaction if an assertion or query fails.
                releaseTransaction();
                await suspensionTransaction;
            }
        }, 30000);
    });

    describe("POST /api/v1/auth/refresh", () => {
        it("should rotate the refresh token successfully", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);
            const password = "StrongPassword123!";

            await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Refresh User",
                    email,
                    password,
                });

            const loginResponse = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            expect(loginResponse.status).toBe(200);

            const oldRefreshCookie = extractRefreshCookie(
                loginResponse.headers["set-cookie"]
            );

            const refreshResponse = await request(app)
                .post("/api/v1/auth/refresh")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .set("Cookie", oldRefreshCookie);

            expect(refreshResponse.status).toBe(200);
            expect(refreshResponse.body.success).toBe(true);
            expect(refreshResponse.body.data.accessToken).toBeDefined();

            const newRefreshCookie = extractRefreshCookie(
                refreshResponse.headers["set-cookie"]
            );

            expect(newRefreshCookie).not.toBe(oldRefreshCookie);

            const user = await prisma.user.findUnique({
                where: { email },
            });

            const tokens = await prisma.refreshToken.findMany({
                where: { userId: user!.id },
                orderBy: { createdAt: "asc" },
            });

            expect(tokens).toHaveLength(2);
            expect(tokens[0].revokedAt).not.toBeNull();
            expect(tokens[0].replacedByTokenId).toBe(tokens[1].id);
            expect(tokens[1].revokedAt).toBeNull();
        }, 30000);
        it.each(["SUSPENDED", "DEACTIVATED"] as const)(
            "should reject refresh for a %s account and revoke its token family",
            async (status) => {
                const rateLimitId = createRateLimitTestId();
                const email = createTestEmail(AUTH_TEST_PREFIX);
                const password = "StrongPassword123!";

                await request(app)
                    .post("/api/v1/auth/register")
                    .set("X-Test-Rate-Limit-ID", rateLimitId)
                    .send({
                        name: "Inactive Refresh User",
                        email,
                        password,
                    });

                const loginResponse = await request(app)
                    .post("/api/v1/auth/login")
                    .set("X-Test-Rate-Limit-ID", rateLimitId)
                    .send({ email, password });

                expect(loginResponse.status).toBe(200);

                const refreshCookie = extractRefreshCookie(
                    loginResponse.headers["set-cookie"]
                );

                const user = await prisma.user.findUnique({
                    where: { email },
                });

                expect(user).not.toBeNull();

                await prisma.user.update({
                    where: { id: user!.id },
                    data: { status },
                });

                const refreshResponse = await request(app)
                    .post("/api/v1/auth/refresh")
                    .set("X-Test-Rate-Limit-ID", rateLimitId)
                    .set("Cookie", refreshCookie);

                expect(refreshResponse.status).toBe(403);
                expect(refreshResponse.body.success).toBe(false);

                const refreshTokens = await prisma.refreshToken.findMany({
                    where: { userId: user!.id },
                });

                expect(refreshTokens.length).toBeGreaterThan(0);

                for (const token of refreshTokens) {
                    expect(token.revokedAt).not.toBeNull();
                }
            },
            30000
        );

        it("should reject refresh-token recovery when the encrypted replacement token is tampered with", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);
            const password = "StrongPassword123!";

            await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Tampered Recovery User",
                    email,
                    password,
                });

            const loginResponse = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            expect(loginResponse.status).toBe(200);

            const originalRefreshCookie = extractRefreshCookie(
                loginResponse.headers["set-cookie"]
            );

            const firstRefreshResponse = await request(app)
                .post("/api/v1/auth/refresh")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .set("Cookie", originalRefreshCookie);

            expect(firstRefreshResponse.status).toBe(200);

            const user = await prisma.user.findUnique({
                where: { email },
            });

            expect(user).not.toBeNull();

            const originalToken = await prisma.refreshToken.findFirst({
                where: {
                    userId: user!.id,
                    revokedAt: { not: null },
                },
            });

            expect(originalToken).not.toBeNull();
            expect(originalToken!.replacementTokenEncrypted).toBeTruthy();

            await prisma.refreshToken.update({
                where: { id: originalToken!.id },
                data: {
                    replacementTokenEncrypted: "tampered-encrypted-data",
                },
            });

            const secondRefreshResponse = await request(app)
                .post("/api/v1/auth/refresh")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .set("Cookie", originalRefreshCookie);

            expect(secondRefreshResponse.status).toBe(401);

            const tokens = await prisma.refreshToken.findMany({
                where: { userId: user!.id },
            });

            for (const token of tokens) {
                expect(token.revokedAt).not.toBeNull();
            }

            // The replacement token must not be accepted.
            const replacementCookie = extractRefreshCookie(
                firstRefreshResponse.headers["set-cookie"]
            );

            const replacementRefreshResponse = await request(app)
                .post("/api/v1/auth/refresh")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .set("Cookie", replacementCookie);

            expect(replacementRefreshResponse.status).toBe(401);
        }, 60000);


        it("should return the same replacement token for concurrent refresh requests", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);
            const password = "StrongPassword123!";

            await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Concurrent Refresh User",
                    email,
                    password,
                });

            const loginResponse = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            expect(loginResponse.status).toBe(200);

            const originalRefreshCookie = extractRefreshCookie(
                loginResponse.headers["set-cookie"]
            );

            const [firstResponse, secondResponse] = await Promise.all([
                request(app)
                    .post("/api/v1/auth/refresh")
                    .set("X-Test-Rate-Limit-ID", rateLimitId)
                    .set("Cookie", originalRefreshCookie),

                request(app)
                    .post("/api/v1/auth/refresh")
                    .set("X-Test-Rate-Limit-ID", rateLimitId)
                    .set("Cookie", originalRefreshCookie),
            ]);

            expect(firstResponse.status).toBe(200);
            expect(secondResponse.status).toBe(200);

            const firstReplacementCookie = extractRefreshCookie(
                firstResponse.headers["set-cookie"]
            );

            const secondReplacementCookie = extractRefreshCookie(
                secondResponse.headers["set-cookie"]
            );

            expect(firstReplacementCookie).toBe(secondReplacementCookie);

            const user = await prisma.user.findUnique({
                where: { email },
            });

            const tokens = await prisma.refreshToken.findMany({
                where: { userId: user!.id },
            });

            expect(tokens).toHaveLength(2);

            const oldToken = tokens.find(
                (token) => token.revokedAt !== null
            );

            const replacementToken = tokens.find(
                (token) => token.revokedAt === null
            );

            expect(oldToken).toBeDefined();
            expect(replacementToken).toBeDefined();

            expect(oldToken!.replacedByTokenId).toBe(
                replacementToken!.id
            );

            expect(oldToken!.replacementTokenEncrypted).toBeDefined();
            expect(oldToken!.replacementTokenExpiresAt).not.toBeNull();
        }, 30000);

        it("should detect refresh-token reuse after the recovery window and revoke the entire token family", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);
            const password = "StrongPassword123!";

            await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Reuse User",
                    email,
                    password,
                });

            const loginResponse = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            expect(loginResponse.status).toBe(200);

            const originalRefreshCookie = extractRefreshCookie(
                loginResponse.headers["set-cookie"]
            );

            const firstRefreshResponse = await request(app)
                .post("/api/v1/auth/refresh")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .set("Cookie", originalRefreshCookie);

            expect(firstRefreshResponse.status).toBe(200);

            const user = await prisma.user.findUnique({
                where: { email },
            });

            expect(user).not.toBeNull();

            // Simulate expiration of the recovery window.
            await prisma.refreshToken.updateMany({
                where: {
                    userId: user!.id,
                    revokedAt: {
                        not: null,
                    },
                },
                data: {
                    replacementTokenExpiresAt: new Date(
                        Date.now() - 1000
                    ),
                },
            });

            const secondRefreshResponse = await request(app)
                .post("/api/v1/auth/refresh")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .set("Cookie", originalRefreshCookie);

            expect(secondRefreshResponse.status).toBe(401);

            const tokens = await prisma.refreshToken.findMany({
                where: { userId: user!.id },
            });

            expect(tokens.length).toBeGreaterThanOrEqual(2);

            for (const token of tokens) {
                expect(token.revokedAt).not.toBeNull();
            }
        }, 60000);
    });

    describe("POST /api/v1/auth/logout", () => {
        it("should revoke the current session and clear the refresh cookie", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);
            const password = "StrongPassword123!";

            await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Logout User",
                    email,
                    password,
                });

            const loginResponse = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            expect(loginResponse.status).toBe(200);

            const refreshCookie = extractRefreshCookie(
                loginResponse.headers["set-cookie"]
            );

            const user = await prisma.user.findUnique({
                where: { email },
            });

            expect(user).not.toBeNull();

            const logoutResponse = await request(app)
                .post("/api/v1/auth/logout")
                .set("Cookie", refreshCookie);

            expect(logoutResponse.status).toBe(200);
            expect(logoutResponse.body.success).toBe(true);

            const clearedCookie = findRefreshCookieHeader(
                logoutResponse.headers["set-cookie"]
            );

            expect(clearedCookie).toBeDefined();
            expect(clearedCookie).toContain("taskflow_refresh_token=;");

            const tokens = await prisma.refreshToken.findMany({
                where: { userId: user!.id },
            });

            expect(tokens).toHaveLength(1);
            expect(tokens[0].revokedAt).not.toBeNull();
        }, 30000);

        it("should reject refresh after logout", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);
            const password = "StrongPassword123!";

            const registerResponse = await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Refresh After Logout User",
                    email,
                    password,
                });

            expect(registerResponse.status).toBe(201);

            const loginResponse = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            expect(loginResponse.status).toBe(200);

            const refreshCookie = extractRefreshCookie(
                loginResponse.headers["set-cookie"]
            );

            const logoutResponse = await request(app)
                .post("/api/v1/auth/logout")
                .set("Cookie", refreshCookie);

            expect(logoutResponse.status).toBe(200);

            const refreshResponse = await request(app)
                .post("/api/v1/auth/refresh")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .set("Cookie", refreshCookie);

            expect(refreshResponse.status).toBe(401);
        }, 30000);
        it("should not allow a concurrent refresh request to restore a logged-out session", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);
            const password = "StrongPassword123!";

            await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Concurrent Logout User",
                    email,
                    password,
                });

            const loginResponse = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            expect(loginResponse.status).toBe(200);

            const originalRefreshCookie = extractRefreshCookie(
                loginResponse.headers["set-cookie"]
            );

            // Start refresh and logout simultaneously using the same token.
            const [refreshResponse, logoutResponse] = await Promise.all([
                request(app)
                    .post("/api/v1/auth/refresh")
                    .set("X-Test-Rate-Limit-ID", rateLimitId)
                    .set("Cookie", originalRefreshCookie),

                request(app)
                    .post("/api/v1/auth/logout")
                    .set("Cookie", originalRefreshCookie),
            ]);

            expect(logoutResponse.status).toBe(200);

            // Whether refresh succeeded or not, the session must be unusable.
            expect([200, 401]).toContain(refreshResponse.status);

            const user = await prisma.user.findUnique({
                where: { email },
            });

            expect(user).not.toBeNull();

            const tokens = await prisma.refreshToken.findMany({
                where: {
                    userId: user!.id,
                },
            });

            // Every token in this session family must be revoked.
            expect(tokens.length).toBeGreaterThanOrEqual(1);

            const familyId = tokens[0].familyId;

            const familyTokens = tokens.filter(
                (token) => token.familyId === familyId
            );

            for (const token of familyTokens) {
                expect(token.revokedAt).not.toBeNull();
            }

            // If refresh returned a replacement cookie, verify it cannot be used.
            if (refreshResponse.status === 200) {
                const replacementCookie = extractRefreshCookie(
                    refreshResponse.headers["set-cookie"]
                );

                const followUpRefresh = await request(app)
                    .post("/api/v1/auth/refresh")
                    .set("X-Test-Rate-Limit-ID", rateLimitId)
                    .set("Cookie", replacementCookie);

                expect(followUpRefresh.status).toBe(401);
            }
        }, 60000);
    });

    describe("POST /api/v1/auth/logout-all", () => {
        it("should revoke all active sessions for the authenticated user", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);
            const password = "StrongPassword123!";

            await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Logout All User",
                    email,
                    password,
                });

            // Create the first session.
            const firstLogin = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            expect(firstLogin.status).toBe(200);

            const accessToken = firstLogin.body.data.accessToken;

            // Create another session for the same user.
            const secondLogin = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            expect(secondLogin.status).toBe(200);

            const user = await prisma.user.findUnique({
                where: { email },
            });

            expect(user).not.toBeNull();

            const sessionsBeforeLogout = await prisma.refreshToken.findMany({
                where: { userId: user!.id },
            });

            expect(sessionsBeforeLogout).toHaveLength(2);

            for (const session of sessionsBeforeLogout) {
                expect(session.revokedAt).toBeNull();
            }

            const logoutResponse = await request(app)
                .post("/api/v1/auth/logout-all")
                .set("Authorization", `Bearer ${accessToken}`);

            expect(logoutResponse.status).toBe(200);
            expect(logoutResponse.body.success).toBe(true);

            const sessionsAfterLogout = await prisma.refreshToken.findMany({
                where: { userId: user!.id },
            });

            expect(sessionsAfterLogout).toHaveLength(2);

            for (const session of sessionsAfterLogout) {
                expect(session.revokedAt).not.toBeNull();
            }
        }, 30000);

        it("should reject refresh after logout-all", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);
            const password = "StrongPassword123!";

            await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Refresh After Logout All User",
                    email,
                    password,
                });

            // Create two independent sessions.
            const firstLogin = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            const secondLogin = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            expect(firstLogin.status).toBe(200);
            expect(secondLogin.status).toBe(200);

            const firstRefreshCookie = extractRefreshCookie(
                firstLogin.headers["set-cookie"]
            );

            const secondRefreshCookie = extractRefreshCookie(
                secondLogin.headers["set-cookie"]
            );

            const accessToken = firstLogin.body.data.accessToken;

            // Log out from all devices.
            const logoutAllResponse = await request(app)
                .post("/api/v1/auth/logout-all")
                .set("Authorization", `Bearer ${accessToken}`);

            expect(logoutAllResponse.status).toBe(200);

            // Both sessions must now be unusable.
            const [firstRefreshResponse, secondRefreshResponse] =
                await Promise.all([
                    request(app)
                        .post("/api/v1/auth/refresh")
                        .set("X-Test-Rate-Limit-ID", rateLimitId)
                        .set("Cookie", firstRefreshCookie),

                    request(app)
                        .post("/api/v1/auth/refresh")
                        .set("X-Test-Rate-Limit-ID", rateLimitId)
                        .set("Cookie", secondRefreshCookie),
                ]);

            expect(firstRefreshResponse.status).toBe(401);
            expect(secondRefreshResponse.status).toBe(401);
        }, 30000);

        it("should not allow concurrent refresh to restore a session after logout-all", async () => {
            const rateLimitId = createRateLimitTestId();
            const email = createTestEmail(AUTH_TEST_PREFIX);
            const password = "StrongPassword123!";

            await request(app)
                .post("/api/v1/auth/register")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({
                    name: "Concurrent Logout All User",
                    email,
                    password,
                });

            const loginResponse = await request(app)
                .post("/api/v1/auth/login")
                .set("X-Test-Rate-Limit-ID", rateLimitId)
                .send({ email, password });

            expect(loginResponse.status).toBe(200);

            const originalRefreshCookie = extractRefreshCookie(
                loginResponse.headers["set-cookie"]
            );

            const accessToken = loginResponse.body.data.accessToken;

            const [refreshResponse, logoutAllResponse] = await Promise.all([
                request(app)
                    .post("/api/v1/auth/refresh")
                    .set("X-Test-Rate-Limit-ID", rateLimitId)
                    .set("Cookie", originalRefreshCookie),

                request(app)
                    .post("/api/v1/auth/logout-all")
                    .set("Authorization", `Bearer ${accessToken}`),
            ]);

            expect(logoutAllResponse.status).toBe(200);
            expect([200, 401]).toContain(refreshResponse.status);

            const user = await prisma.user.findUnique({
                where: { email },
            });

            expect(user).not.toBeNull();
            expect(user!.tokenVersion).toBeGreaterThan(0);

            const tokens = await prisma.refreshToken.findMany({
                where: { userId: user!.id },
            });

            for (const token of tokens) {
                expect(token.revokedAt).not.toBeNull();
            }

            if (refreshResponse.status === 200) {
                const replacementCookie = extractRefreshCookie(
                    refreshResponse.headers["set-cookie"]
                );

                const followUpRefresh = await request(app)
                    .post("/api/v1/auth/refresh")
                    .set("X-Test-Rate-Limit-ID", rateLimitId)
                    .set("Cookie", replacementCookie);

                expect(followUpRefresh.status).toBe(401);
            }
        }, 60000);

        it("should reject logout-all without authentication", async () => {
            const response = await request(app)
                .post("/api/v1/auth/logout-all");

            expect(response.status).toBe(401);
            expect(response.body.success).toBe(false);
        });
    });
});
