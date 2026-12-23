
import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";

const mockWorkerClose = jest.fn<() => Promise<void>>();
const mockRedisQuit = jest.fn<() => Promise<unknown>>();
const mockPrismaDisconnect = jest.fn<() => Promise<void>>();

const mockLoggerInfo = jest.fn();
const mockLoggerWarn = jest.fn();
const mockLoggerError = jest.fn();
const mockLoggerFatal = jest.fn();

const mockPrepareJobExecution = jest.fn<
    (bullJob: never, workerId: string) => Promise<unknown>
>();

const mockExecuteStartedJob = jest.fn<
    (job: unknown, signal: AbortSignal) => Promise<unknown>
>();

let mockWorkerProcessor:
    | ((job: never) => Promise<unknown>)
    | undefined;

jest.unstable_mockModule("bullmq", () => ({
    Worker: jest.fn<
        (
            queueName: string,
            processor: (job: never) => Promise<unknown>,
        ) => {
            on: jest.Mock;
            close: typeof mockWorkerClose;
        }
    >().mockImplementation(
        (
            _queueName: string,
            processor: (job: never) => Promise<unknown>,
        ) => {
            mockWorkerProcessor = processor;

            return {
                on: jest.fn(),
                close: mockWorkerClose,
            };
        },
    ),
}));

jest.unstable_mockModule("../../src/config/env.js", () => ({
    env: {
        WORKER_QUEUE_NAME: "default",
        WORKER_CONCURRENCY: 5,
        WORKER_SHUTDOWN_TIMEOUT_MS: 30_000,
    },
}));

jest.unstable_mockModule("../../src/config/database.js", () => ({
    prisma: {
        $disconnect: mockPrismaDisconnect,
    },
}));

jest.unstable_mockModule("../../src/config/queue.js", () => ({
    default: {
        quit: mockRedisQuit,
    },
}));

jest.unstable_mockModule("../../src/config/logger.js", () => ({
    default: {
        info: mockLoggerInfo,
        warn: mockLoggerWarn,
        error: mockLoggerError,
        fatal: mockLoggerFatal,
    },
}));

jest.unstable_mockModule(
    "../../src/modules/worker/worker.processor.js",
    () => ({
        prepareJobExecution: mockPrepareJobExecution,
    }),
);

jest.unstable_mockModule(
    "../../src/modules/worker/worker.service.js",
    () => ({
        executeStartedJob: mockExecuteStartedJob,
    }),
);

describe("Worker Runner Unit Tests", () => {
    let shutdown: (signal: string) => Promise<void>;

    let registeredListeners: {
        SIGINT?: () => void;
        SIGTERM?: () => void;
        uncaughtException?: (error: Error) => void;
        unhandledRejection?: (
            reason: unknown,
            promise: Promise<unknown>,
        ) => void;
    };

    const originalExitCode = process.exitCode;

    const preparedJob = {
        status: "STARTED",
        job: {
            jobId: "job-123",
            executionGeneration: 1,
        },
    };

    beforeEach(async () => {
        jest.resetModules();

        mockWorkerProcessor = undefined;

        mockWorkerClose.mockReset().mockResolvedValue(undefined);
        mockRedisQuit.mockReset().mockResolvedValue("OK");
        mockPrismaDisconnect.mockReset().mockResolvedValue(undefined);

        mockLoggerInfo.mockReset();
        mockLoggerWarn.mockReset();
        mockLoggerError.mockReset();
        mockLoggerFatal.mockReset();

        mockPrepareJobExecution.mockReset();
        mockExecuteStartedJob.mockReset();

        process.exitCode = 0;

        const runner = await import(
            "../../src/modules/worker/worker.runner.js"
        );

        shutdown = runner.shutdown;

        registeredListeners = {
            SIGINT: process.listeners("SIGINT").at(-1) as
                | (() => void)
                | undefined,

            SIGTERM: process.listeners("SIGTERM").at(-1) as
                | (() => void)
                | undefined,

            uncaughtException: process.listeners(
                "uncaughtException",
            ).at(-1) as
                | ((error: Error) => void)
                | undefined,

            unhandledRejection: process.listeners(
                "unhandledRejection",
            ).at(-1) as
                | ((
                    reason: unknown,
                    promise: Promise<unknown>,
                ) => void)
                | undefined,
        };
    });

    afterEach(() => {
        if (registeredListeners.SIGINT) {
            process.removeListener(
                "SIGINT",
                registeredListeners.SIGINT,
            );
        }

        if (registeredListeners.SIGTERM) {
            process.removeListener(
                "SIGTERM",
                registeredListeners.SIGTERM,
            );
        }

        if (registeredListeners.uncaughtException) {
            process.removeListener(
                "uncaughtException",
                registeredListeners.uncaughtException,
            );
        }

        if (registeredListeners.unhandledRejection) {
            process.removeListener(
                "unhandledRejection",
                registeredListeners.unhandledRejection,
            );
        }

        process.exitCode = originalExitCode;
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    it("should close worker, Redis, and PostgreSQL in order", async () => {
        const callOrder: string[] = [];

        mockWorkerClose.mockImplementation(async () => {
            callOrder.push("worker");
        });

        mockRedisQuit.mockImplementation(async () => {
            callOrder.push("redis");
            return "OK";
        });

        mockPrismaDisconnect.mockImplementation(async () => {
            callOrder.push("postgres");
        });

        await shutdown("SIGTERM");

        expect(callOrder).toEqual([
            "worker",
            "redis",
            "postgres",
        ]);
    });

    it("should wait for active jobs before closing Redis and PostgreSQL", async () => {
        let resolveWorkerClose!: () => void;

        mockWorkerClose.mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    resolveWorkerClose = resolve;
                }),
        );

        const shutdownTask = shutdown("SIGTERM");

        await Promise.resolve();

        expect(mockWorkerClose).toHaveBeenCalledTimes(1);
        expect(mockRedisQuit).not.toHaveBeenCalled();
        expect(mockPrismaDisconnect).not.toHaveBeenCalled();

        resolveWorkerClose();
        await shutdownTask;

        expect(mockRedisQuit).toHaveBeenCalledTimes(1);
        expect(mockPrismaDisconnect).toHaveBeenCalledTimes(1);
    });

    it("should not duplicate cleanup for repeated shutdown calls", async () => {
        let resolveWorkerClose!: () => void;

        mockWorkerClose.mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    resolveWorkerClose = resolve;
                }),
        );

        const firstShutdown = shutdown("SIGTERM");
        const secondShutdown = shutdown("SIGINT");

        expect(mockWorkerClose).toHaveBeenCalledTimes(1);

        resolveWorkerClose();

        await Promise.all([firstShutdown, secondShutdown]);

        expect(mockRedisQuit).toHaveBeenCalledTimes(1);
        expect(mockPrismaDisconnect).toHaveBeenCalledTimes(1);
    });

    it("should set process exit code when shutdown fails", async () => {
        const error = new Error("Worker close failed");

        mockWorkerClose.mockRejectedValue(error);

        await shutdown("SIGTERM");

        expect(mockLoggerFatal).toHaveBeenCalledWith(
            expect.objectContaining({ error }),
            "Worker shutdown failed",
        );

        expect(process.exitCode).toBe(1);
        expect(mockRedisQuit).not.toHaveBeenCalled();
        expect(mockPrismaDisconnect).not.toHaveBeenCalled();
    });

    it("should force process exit when shutdown times out", async () => {
        jest.useFakeTimers();

        const mockProcessExit = jest
            .spyOn(process, "exit")
            .mockImplementation((() => undefined) as never);

        mockWorkerClose.mockImplementation(
            () => new Promise<void>(() => { }),
        );

        void shutdown("SIGTERM");

        await jest.advanceTimersByTimeAsync(30_000);

        expect(mockProcessExit).toHaveBeenCalledWith(1);

        expect(mockLoggerFatal).toHaveBeenCalledWith(
            expect.objectContaining({
                timeoutMs: 30_000,
            }),
            "Worker graceful shutdown timed out",
        );
    });

    it("should abort active execution during shutdown", async () => {
        mockPrepareJobExecution.mockImplementation(
            async () => preparedJob,
        );

        let resolveExecution!: (value: unknown) => void;
        let executionSignal: AbortSignal | undefined;

        mockExecuteStartedJob.mockImplementation(
            (_job, signal) => {
                executionSignal = signal;

                return new Promise<unknown>((resolve) => {
                    resolveExecution = resolve;
                });
            },
        );

        let processingTask!: Promise<unknown>;

        mockWorkerClose.mockImplementation(async () => {
            await processingTask;
        });

        expect(mockWorkerProcessor).toBeDefined();

        processingTask = mockWorkerProcessor!({} as never);

        await Promise.resolve();

        expect(executionSignal).toBeDefined();
        expect(executionSignal!.aborted).toBe(false);

        const shutdownTask = shutdown("SIGTERM");

        // Shutdown must signal active execution immediately.
        expect(executionSignal!.aborted).toBe(true);

        // Simulate the handler/service completing its cleanup.
        resolveExecution({
            status: "LEASE_LOST",
        });

        await Promise.all([
            processingTask,
            shutdownTask,
        ]);

        expect(mockRedisQuit).toHaveBeenCalledTimes(1);
        expect(mockPrismaDisconnect).toHaveBeenCalledTimes(1);
    });

    it("should abort a delivery that is still being prepared during shutdown", async () => {
        let resolvePreparation!: (value: unknown) => void;

        mockPrepareJobExecution.mockImplementation(
            () =>
                new Promise<unknown>((resolve) => {
                    resolvePreparation = resolve;
                }),
        );

        let executionSignal: AbortSignal | undefined;

        mockExecuteStartedJob.mockImplementation(
            (_job, signal) => {
                executionSignal = signal;

                return Promise.resolve({
                    status: "LEASE_LOST",
                });
            },
        );

        let processingTask!: Promise<unknown>;

        mockWorkerClose.mockImplementation(async () => {
            await processingTask;
        });

        expect(mockWorkerProcessor).toBeDefined();

        processingTask = mockWorkerProcessor!({} as never);

        // The processor has started preparation but has not finished.
        expect(resolvePreparation).toBeDefined();

        const shutdownTask = shutdown("SIGTERM");

        // Finish preparation after shutdown has already started.
        resolvePreparation(preparedJob);

        await Promise.all([
            processingTask,
            shutdownTask,
        ]);

        expect(executionSignal).toBeDefined();
        expect(executionSignal!.aborted).toBe(true);

        expect(mockExecuteStartedJob).toHaveBeenCalledTimes(1);

        expect(mockRedisQuit).toHaveBeenCalledTimes(1);
        expect(mockPrismaDisconnect).toHaveBeenCalledTimes(1);
    });

    it("should trigger graceful shutdown on SIGTERM", async () => {
        expect(registeredListeners.SIGTERM).toBeDefined();

        registeredListeners.SIGTERM!();

        await shutdown("test");

        expect(mockWorkerClose).toHaveBeenCalledTimes(1);
        expect(mockRedisQuit).toHaveBeenCalledTimes(1);
        expect(mockPrismaDisconnect).toHaveBeenCalledTimes(1);

        expect(mockLoggerInfo).toHaveBeenCalledWith(
            expect.objectContaining({ signal: "SIGTERM" }),
            "Worker graceful shutdown started",
        );
    });

    it("should trigger graceful shutdown on SIGINT", async () => {
        expect(registeredListeners.SIGINT).toBeDefined();

        registeredListeners.SIGINT!();

        await shutdown("test");

        expect(mockWorkerClose).toHaveBeenCalledTimes(1);
        expect(mockRedisQuit).toHaveBeenCalledTimes(1);
        expect(mockPrismaDisconnect).toHaveBeenCalledTimes(1);

        expect(mockLoggerInfo).toHaveBeenCalledWith(
            expect.objectContaining({ signal: "SIGINT" }),
            "Worker graceful shutdown started",
        );
    });
});
