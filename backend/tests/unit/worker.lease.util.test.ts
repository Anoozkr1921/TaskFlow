import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

const RENEW_INTERVAL_MS = 10_000;
import type {
    RenewLeaseResult,
    WorkerExecutionContext,
} from "../../src/modules/jobs/job.types.js";

const renewLeaseMock = jest.fn<
    (
        context: WorkerExecutionContext,
    ) => Promise<RenewLeaseResult | null>
>();

jest.unstable_mockModule("../../src/modules/jobs/job.repository.js", () => ({
    jobRepository: {
        renewLease: renewLeaseMock,
    },
}));

const { startWorkerLeaseHeartbeat } = await import(
    "../../src/modules/worker/worker.lease.util.js"
);

describe("Worker Lease Heartbeat", () => {
    const context: WorkerExecutionContext = {
        jobId: "job-123",
        workerId: "worker-123",
        executionGeneration: 1,
    };

    const renewedLease: RenewLeaseResult = {
        status: "RENEWED",
        jobId: context.jobId,
        workerId: context.workerId,
        executionGeneration: context.executionGeneration,
        leaseExpiresAt: new Date(Date.now() + 60_000),
    };

    beforeEach(() => {
        jest.useFakeTimers();
        renewLeaseMock.mockReset();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("should periodically renew the worker lease", async () => {
        renewLeaseMock.mockResolvedValue(renewedLease);

        const controller = new AbortController();

        const heartbeat = startWorkerLeaseHeartbeat(
            context,
            controller,
        );

        await jest.advanceTimersByTimeAsync(
            RENEW_INTERVAL_MS,
        );

        expect(renewLeaseMock).toHaveBeenCalledTimes(1);
        expect(renewLeaseMock.mock.calls[0]![0]).toEqual(context);
        expect(controller.signal.aborted).toBe(false);
        expect(heartbeat.getFailure()).toBeNull();

        await jest.advanceTimersByTimeAsync(
            RENEW_INTERVAL_MS,
        );

        expect(renewLeaseMock).toHaveBeenCalledTimes(2);

        await heartbeat.stop();
    });

    it("should abort execution when the lease is lost", async () => {
        renewLeaseMock.mockResolvedValue(null);

        const controller = new AbortController();

        const heartbeat = startWorkerLeaseHeartbeat(
            context,
            controller,
        );

        await jest.advanceTimersByTimeAsync(
            RENEW_INTERVAL_MS,
        );

        expect(controller.signal.aborted).toBe(true);
        expect(heartbeat.getFailure()).toBeInstanceOf(Error);
        expect(renewLeaseMock).toHaveBeenCalledTimes(1);

        await heartbeat.stop();

        await jest.advanceTimersByTimeAsync(
            RENEW_INTERVAL_MS * 2,
        );

        expect(renewLeaseMock).toHaveBeenCalledTimes(1);
    });

    it("should abort execution when lease renewal throws an error", async () => {
        const databaseError = new Error("Database connection failed");

        renewLeaseMock.mockRejectedValue(databaseError);

        const controller = new AbortController();

        const heartbeat = startWorkerLeaseHeartbeat(
            context,
            controller,
        );

        await jest.advanceTimersByTimeAsync(
            RENEW_INTERVAL_MS,
        );

        expect(controller.signal.aborted).toBe(true);
        expect(heartbeat.getFailure()).toBe(databaseError);

        await heartbeat.stop();
    });

    it("should wait for an in-flight renewal when stopping", async () => {
        let resolveRenewal!: (
            value: RenewLeaseResult | null,
        ) => void;

        renewLeaseMock.mockImplementation(
            () =>
                new Promise<RenewLeaseResult | null>((resolve) => {
                    resolveRenewal = resolve;
                }),
        );

        const controller = new AbortController();

        const heartbeat = startWorkerLeaseHeartbeat(
            context,
            controller,
        );

        await jest.advanceTimersByTimeAsync(
            RENEW_INTERVAL_MS,
        );

        expect(renewLeaseMock).toHaveBeenCalledTimes(1);

        let stopCompleted = false;

        const stopPromise = heartbeat.stop().then(() => {
            stopCompleted = true;
        });

        await Promise.resolve();

        expect(stopCompleted).toBe(false);

        resolveRenewal(renewedLease);

        await stopPromise;

        expect(stopCompleted).toBe(true);
        expect(controller.signal.aborted).toBe(false);
    });
    it("should not renew the lease after stopping before the first renewal", async () => {
        renewLeaseMock.mockResolvedValue(renewedLease);

        const controller = new AbortController();

        const heartbeat = startWorkerLeaseHeartbeat(
            context,
            controller,
        );

        await heartbeat.stop();

        await jest.advanceTimersByTimeAsync(
            RENEW_INTERVAL_MS * 2,
        );

        expect(renewLeaseMock).not.toHaveBeenCalled();
        expect(controller.signal.aborted).toBe(false);
        expect(heartbeat.getFailure()).toBeNull();
    });

    it("should not start a renewal after external abort", async () => {
        renewLeaseMock.mockResolvedValue(renewedLease);

        const controller = new AbortController();

        const heartbeat = startWorkerLeaseHeartbeat(
            context,
            controller,
        );

        // Abort before the first scheduled renewal.
        controller.abort(new Error("Worker shutting down"));

        await jest.advanceTimersByTimeAsync(
            RENEW_INTERVAL_MS * 2,
        );

        expect(renewLeaseMock).not.toHaveBeenCalled();
        expect(controller.signal.aborted).toBe(true);
        expect(heartbeat.getFailure()).toBeNull();

        await heartbeat.stop();
    });

    it("should not schedule another renewal when aborted during an in-flight renewal", async () => {
        let resolveRenewal!: (
            value: RenewLeaseResult | null,
        ) => void;

        renewLeaseMock.mockImplementation(
            () =>
                new Promise<RenewLeaseResult | null>((resolve) => {
                    resolveRenewal = resolve;
                }),
        );

        const controller = new AbortController();

        const heartbeat = startWorkerLeaseHeartbeat(
            context,
            controller,
        );

        await jest.advanceTimersByTimeAsync(
            RENEW_INTERVAL_MS,
        );

        expect(renewLeaseMock).toHaveBeenCalledTimes(1);

        // Abort while the database renewal is still pending.
        controller.abort(new Error("Worker shutting down"));

        resolveRenewal(renewedLease);

        await heartbeat.stop();

        await jest.advanceTimersByTimeAsync(
            RENEW_INTERVAL_MS * 2,
        );

        expect(renewLeaseMock).toHaveBeenCalledTimes(1);
        expect(heartbeat.getFailure()).toBeNull();
    });

});