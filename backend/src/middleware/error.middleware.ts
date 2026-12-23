
import type { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";

import { Prisma } from "../generated/prisma/client.js";
import { AppError } from "../utils/AppError.js";
import logger from "../config/logger.js";

const BODY_PARSER_ERRORS: Record<
    string,
    { statusCode: number; message: string }
> = {
    "entity.parse.failed": {
        statusCode: 400,
        message: "Invalid JSON payload",
    },
    "entity.too.large": {
        statusCode: 413,
        message: "Request body too large",
    },
    "encoding.unsupported": {
        statusCode: 415,
        message: "Unsupported content encoding",
    },
    "charset.unsupported": {
        statusCode: 415,
        message: "Unsupported character encoding",
    },
    "request.aborted": {
        statusCode: 400,
        message: "Request was aborted",
    },
    "request.size.invalid": {
        statusCode: 400,
        message: "Invalid request body size",
    },
    "entity.verify.failed": {
        statusCode: 403,
        message: "Request body verification failed",
    },
};

type ErrorWithType = {
    type?: unknown;
};

const getBodyParserError = (
    error: unknown,
): { statusCode: number; message: string } | undefined => {
    if (
        typeof error !== "object" ||
        error === null ||
        !("type" in error)
    ) {
        return undefined;
    }

    const errorType = (error as ErrorWithType).type;

    if (typeof errorType !== "string") {
        return undefined;
    }

    return BODY_PARSER_ERRORS[errorType];
};

export const errorHandler = (
    err: unknown,
    _req: Request,
    res: Response,
    _next: NextFunction,
) => {
    if (err instanceof AppError && err.isOperational) {
        return res.status(err.statusCode).json({
            success: false,
            message: err.message,
        });
    }

    if (err instanceof ZodError) {
        return res.status(400).json({
            success: false,
            message: "Validation failed",
            errors: err.issues.map((issue) => ({
                field: issue.path.join("."),
                message: issue.message,
            })),
        });
    }

    if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
    ) {
        return res.status(409).json({
            success: false,
            message: "A record with these details already exists",
        });
    }

    const bodyParserError = getBodyParserError(err);

    if (bodyParserError) {
        logger.warn(
            {
                errorType:
                    typeof err === "object" &&
                        err !== null &&
                        "type" in err
                        ? err.type
                        : undefined,
                statusCode: bodyParserError.statusCode,
            },
            "Request body parsing failed",
        );

        return res.status(bodyParserError.statusCode).json({
            success: false,
            message: bodyParserError.message,
        });
    }

    logger.error({ err }, "Unhandled application error");

    return res.status(500).json({
        success: false,
        message: "Internal server error",
    });
};
