
import { env } from "./config/env.js";
import { prisma } from "./config/database.js";
import redis from "./config/redis.js";
import logger from "./config/logger.js";
import app from "./app.js";

const server = app.listen(env.PORT, () => {
    logger.info(
        { port: env.PORT },
        "TaskFlow API server started",
    );
});

let shutdownPromise: Promise<void> | undefined;
let isShuttingDown = false;

const closeHttpServer = (): Promise<void> => {
    return new Promise((resolve, reject) => {
        if (!server.listening) {
            resolve();
            return;
        }

        server.close((error) => {
            if (error) {
                reject(error);
                return;
            }

            resolve();
        });

        server.closeIdleConnections();
    });
};

const shutdown = (
    reason: string,
    initialExitCode = 0,
): Promise<void> => {
    if (shutdownPromise) {
        logger.warn(
            { reason },
            "Shutdown already in progress",
        );

        return shutdownPromise;
    }

    isShuttingDown = true;

    logger.info(
        { reason },
        "TaskFlow API shutdown started",
    );

    shutdownPromise = (async () => {
        let exitCode = initialExitCode;

        const shutdownTimer = setTimeout(() => {
            logger.fatal(
                {
                    timeoutMs: env.API_SHUTDOWN_TIMEOUT_MS,
                },
                "API shutdown timed out; force-closing connections",
            );

            server.closeAllConnections();
            process.exit(1);
        }, env.API_SHUTDOWN_TIMEOUT_MS);

        try {
            try {
                await closeHttpServer();

                logger.info(
                    "HTTP server closed successfully",
                );
            } catch (error) {
                exitCode = 1;

                logger.error(
                    { error },
                    "Failed to close HTTP server cleanly",
                );
            }

            try {
                await prisma.$disconnect();

                logger.info(
                    "Prisma disconnected successfully",
                );
            } catch (error) {
                exitCode = 1;

                logger.error(
                    { error },
                    "Failed to disconnect Prisma",
                );
            }

            try {
                if (redis.status !== "end") {
                    await redis.quit();
                }

                logger.info(
                    "Redis disconnected successfully",
                );
            } catch (error) {
                exitCode = 1;

                logger.error(
                    { error },
                    "Failed to disconnect Redis",
                );
            }
        } finally {
            clearTimeout(shutdownTimer);
        }

        process.exitCode = exitCode;

        logger.info(
            { exitCode },
            "TaskFlow API shutdown completed",
        );
    })();

    return shutdownPromise;
};

process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
});

process.on("SIGINT", () => {
    void shutdown("SIGINT");
});

server.on("error", (error) => {
    logger.fatal(
        { error },
        "HTTP server encountered an error",
    );

    void shutdown("HTTP_SERVER_ERROR", 1);
});

server.on("close", () => {
    if (!isShuttingDown) {
        logger.info("HTTP server closed");
    }
});
