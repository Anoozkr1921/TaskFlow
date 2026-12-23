
import {
    afterEach,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";
import type { Request, Response, NextFunction } from "express";

import { Prisma } from "../../src/generated/prisma/client.js";
import { errorHandler } from "../../src/middleware/error.middleware.js";
import logger from "../../src/config/logger.js";

describe("Global Error Handler Unit Tests", () => {
    let mockResponse: {
        status: jest.Mock;
        json: jest.Mock;
    };

    let response: Response;

    beforeEach(() => {
        mockResponse = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn().mockReturnThis(),
        };

        response = mockResponse as unknown as Response;
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    const invokeErrorHandler = (error: unknown) => {
        errorHandler(
            error,
            {} as Request,
            response,
            jest.fn() as NextFunction,
        );
    };

    it("should return 409 for Prisma unique constraint violations", () => {
        const error = new Prisma.PrismaClientKnownRequestError(
            "Unique constraint failed",
            {
                code: "P2002",
                clientVersion: "7.10.1",
                meta: {
                    target: ["email"],
                },
            },
        );

        invokeErrorHandler(error);

        expect(mockResponse.status).toHaveBeenCalledWith(409);
        expect(mockResponse.json).toHaveBeenCalledWith({
            success: false,
            message: "A record with these details already exists",
        });
    });

    it("should not expose Prisma error details in the response", () => {
        const error = new Prisma.PrismaClientKnownRequestError(
            "Sensitive database details",
            {
                code: "P2002",
                clientVersion: "7.10.1",
                meta: {
                    target: ["email"],
                },
            },
        );

        invokeErrorHandler(error);

        const responseBody = mockResponse.json.mock.calls[0]?.[0];

        expect(JSON.stringify(responseBody)).not.toContain(
            "Sensitive database details",
        );
        expect(JSON.stringify(responseBody)).not.toContain("email");
    });

    it("should return 500 for other unexpected Prisma errors", () => {
        const loggerSpy = jest
            .spyOn(logger, "error")
            .mockImplementation(() => undefined);

        const error = new Prisma.PrismaClientKnownRequestError(
            "Record not found",
            {
                code: "P2025",
                clientVersion: "7.10.1",
            },
        );

        invokeErrorHandler(error);

        expect(mockResponse.status).toHaveBeenCalledWith(500);
        expect(mockResponse.json).toHaveBeenCalledWith({
            success: false,
            message: "Internal server error",
        });
        expect(loggerSpy).toHaveBeenCalled();
    });
});
