
/// <reference path="../../src/types/express.d.ts" />

import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import type { Request, Response, NextFunction } from "express";

jest.unstable_mockModule(
    "../../src/modules/auth/token.service.js",
    () => ({
        tokenService: {
            verifyAccessToken: jest.fn(),
        },
    })
);

jest.unstable_mockModule(
    "../../src/modules/auth/auth.repository.js",
    () => ({
        authRepository: {
            findUserById: jest.fn(),
        },
    })
);

const { authenticate } = await import(
    "../../src/middleware/auth.middleware.js"
);

const { tokenService } = await import(
    "../../src/modules/auth/token.service.js"
);

const { authRepository } = await import(
    "../../src/modules/auth/auth.repository.js"
);

describe("Authentication Middleware", () => {
    const userId = "550e8400-e29b-41d4-a716-446655440000";

    let req: Request;
    let res: Response;
    let next: NextFunction;

    const mockVerifyAccessToken = jest.mocked(
        tokenService.verifyAccessToken
    );

    const mockFindUserById = jest.mocked(
        authRepository.findUserById
    );

    type MockUser = {
        id: string;
        name: string | null;
        email: string;
        role: "USER" | "ADMIN";
        status: "ACTIVE" | "SUSPENDED" | "DEACTIVATED";
        tokenVersion: number;
        workspace: {
            id: string;
        } | null;
    };

    const createMockUser = (
        role: MockUser["role"] = "USER",
        status: MockUser["status"] = "ACTIVE",
        tokenVersion = 0
    ): MockUser => ({
        id: userId,
        name: "Test User",
        email: "user@example.com",
        role,
        status,
        tokenVersion,
        workspace: {
            id: "test-workspace-id",
        },
    });
    beforeEach(() => {
        jest.clearAllMocks();

        req = {
            headers: {},
        } as Request;

        res = {} as Response;

        next = jest.fn() as unknown as NextFunction;
    });

    it("should reject requests without an Authorization header", async () => {
        await authenticate(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);

        expect(
            (next as jest.Mock).mock.calls[0][0]
        ).toMatchObject({
            message: "Authentication required",
            statusCode: 401,
        });

        expect(mockVerifyAccessToken).not.toHaveBeenCalled();
    });

    it("should reject requests without the Bearer prefix", async () => {
        req.headers.authorization = "Invalid token";

        await authenticate(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);

        expect(
            (next as jest.Mock).mock.calls[0][0]
        ).toMatchObject({
            message: "Authentication required",
            statusCode: 401,
        });
    });

    it("should reject invalid or expired access tokens", async () => {
        req.headers.authorization = "Bearer invalid-token";

        mockVerifyAccessToken.mockImplementation(() => {
            throw new Error("Invalid token");
        });

        await authenticate(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);

        expect(
            (next as jest.Mock).mock.calls[0][0]
        ).toMatchObject({
            message: "Invalid or expired access token",
            statusCode: 401,
        });

        expect(mockFindUserById).not.toHaveBeenCalled();
    });

    it("should reject a token with mismatched subject and user ID", async () => {
        req.headers.authorization = "Bearer valid-token";

        mockVerifyAccessToken.mockReturnValue({
            sub: userId,
            userId: "550e8400-e29b-41d4-a716-446655440099",
            tokenVersion: 0,
        });

        await authenticate(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);

        expect(
            (next as jest.Mock).mock.calls[0][0]
        ).toMatchObject({
            message: "Invalid access token",
            statusCode: 401,
        });

        expect(mockFindUserById).not.toHaveBeenCalled();
    });

    it("should reject tokens without a valid token version", async () => {
        req.headers.authorization = "Bearer valid-token";

        mockVerifyAccessToken.mockReturnValue({
            sub: userId,
            userId,
        });

        await authenticate(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);

        expect(
            (next as jest.Mock).mock.calls[0][0]
        ).toMatchObject({
            message: "Invalid access token",
            statusCode: 401,
        });

        expect(mockFindUserById).not.toHaveBeenCalled();
    });

    it("should reject requests when the user does not exist", async () => {
        req.headers.authorization = "Bearer valid-token";

        mockVerifyAccessToken.mockReturnValue({
            sub: userId,
            userId,
            tokenVersion: 0,
        });

        mockFindUserById.mockResolvedValue(null);

        await authenticate(req, res, next);

        expect(mockFindUserById).toHaveBeenCalledWith(userId);
        expect(next).toHaveBeenCalledTimes(1);

        expect(
            (next as jest.Mock).mock.calls[0][0]
        ).toMatchObject({
            message: "User not found",
            statusCode: 401,
        });
    });

    it("should reject access tokens with an outdated token version", async () => {
        req.headers.authorization = "Bearer valid-token";

        mockVerifyAccessToken.mockReturnValue({
            sub: userId,
            userId,
            tokenVersion: 0,
        });

        mockFindUserById.mockResolvedValue(
            createMockUser("USER", "ACTIVE", 1) as Awaited<
                ReturnType<typeof authRepository.findUserById>
            >
        );

        await authenticate(req, res, next);

        expect(mockFindUserById).toHaveBeenCalledWith(userId);
        expect(next).toHaveBeenCalledTimes(1);

        expect(
            (next as jest.Mock).mock.calls[0][0]
        ).toMatchObject({
            message: "Access token has been revoked",
            statusCode: 401,
        });

        expect(req.user).toBeUndefined();
    });

    it("should reject suspended accounts", async () => {
        req.headers.authorization = "Bearer valid-token";

        mockVerifyAccessToken.mockReturnValue({
            sub: userId,
            userId,
            tokenVersion: 0,
        });

        mockFindUserById.mockResolvedValue(
            createMockUser("USER", "SUSPENDED") as Awaited<
                ReturnType<typeof authRepository.findUserById>
            >
        );

        await authenticate(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);

        expect(
            (next as jest.Mock).mock.calls[0][0]
        ).toMatchObject({
            message: "Your account is not active",
            statusCode: 403,
        });
    });

    it("should authenticate active users using the current database role", async () => {
        req.headers.authorization = "Bearer valid-token";

        mockVerifyAccessToken.mockReturnValue({
            sub: userId,
            userId,
            role: "USER",
            tokenVersion: 0,
        });

        mockFindUserById.mockResolvedValue(
            createMockUser("ADMIN", "ACTIVE", 0) as Awaited<
                ReturnType<typeof authRepository.findUserById>
            >
        );

        await authenticate(req, res, next);

        expect(req.user).toEqual({
            userId,
            role: "ADMIN",
            workspaceId: "test-workspace-id",
        });

        expect(next).toHaveBeenCalledTimes(1);
        expect(next).toHaveBeenCalledWith();
    });
});
