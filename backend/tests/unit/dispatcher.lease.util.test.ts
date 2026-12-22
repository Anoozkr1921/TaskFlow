
import { describe, expect, it, jest } from "@jest/globals";

import { runWithLeaseHeartbeat } from "../../src/modules/outbox-dispatcher/dispatcher.lease.util.js";

describe("Dispatcher Lease Heartbeat Utility", () => {
    it("should not renew the lease when the operation finishes before the interval", async () => {
        const renewLease = jest.fn<() => Promise<boolean>>()
            .mockResolvedValue(true);

        const result = await runWithLeaseHeartbeat(
            async () => "published",
            {
                intervalMs: 1000,
                renewLease,
            },
        );

        expect(result).toEqual({
            value: "published",
            leaseLost: false,
        });

        expect(renewLease).not.toHaveBeenCalled();
    });

    it("should renew the lease during a long-running operation", async () => {
        const renewLease = jest.fn<() => Promise<boolean>>()
            .mockResolvedValue(true);

        const resultPromise = runWithLeaseHeartbeat(
            async () => {
                await new Promise((resolve) => setTimeout(resolve, 50));
                return "published";
            },
            {
                intervalMs: 10,
                renewLease,
            },
        );

        const result = await resultPromise;

        expect(result).toEqual({
            value: "published",
            leaseLost: false,
        });

        expect(renewLease).toHaveBeenCalled();
    });

    it("should report lease loss when renewal returns false", async () => {
        const renewLease = jest.fn<() => Promise<boolean>>()
            .mockResolvedValue(false);

        const result = await runWithLeaseHeartbeat(
            async () => {
                await new Promise((resolve) => setTimeout(resolve, 30));
                return "published";
            },
            {
                intervalMs: 5,
                renewLease,
            },
        );

        expect(result).toEqual({
            value: "published",
            leaseLost: true,
        });

        expect(renewLease).toHaveBeenCalledTimes(1);
    });

    it("should propagate heartbeat renewal errors", async () => {
        const renewalError = new Error("Database unavailable");

        const renewLease = jest.fn<() => Promise<boolean>>()
            .mockRejectedValue(renewalError);

        await expect(
            runWithLeaseHeartbeat(
                async () => {
                    await new Promise((resolve) => setTimeout(resolve, 30));
                    return "published";
                },
                {
                    intervalMs: 5,
                    renewLease,
                },
            ),
        ).rejects.toThrow("Database unavailable");

        expect(renewLease).toHaveBeenCalledTimes(1);
    });

    it("should stop the heartbeat and propagate operation errors", async () => {
        const operationError = new Error("Queue publication failed");

        const renewLease = jest.fn<() => Promise<boolean>>()
            .mockResolvedValue(true);

        await expect(
            runWithLeaseHeartbeat(
                async () => {
                    await new Promise((resolve) => setTimeout(resolve, 30));
                    throw operationError;
                },
                {
                    intervalMs: 5,
                    renewLease,
                },
            ),
        ).rejects.toThrow("Queue publication failed");

        const callsAfterCompletion = renewLease.mock.calls.length;

        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(renewLease).toHaveBeenCalledTimes(callsAfterCompletion);
    });

    it("should wait for an in-flight renewal before returning", async () => {
        let finishRenewal!: (value: boolean) => void;

        const renewLease = jest.fn<() => Promise<boolean>>(
            () =>
                new Promise<boolean>((resolve) => {
                    finishRenewal = resolve;
                }),
        );

        let finishOperation!: () => void;

        const operation = new Promise<string>((resolve) => {
            finishOperation = () => resolve("published");
        });

        const resultPromise = runWithLeaseHeartbeat(
            () => operation,
            {
                intervalMs: 5,
                renewLease,
            },
        );

        // Wait until the renewal has started.
        await new Promise((resolve) => setTimeout(resolve, 15));

        expect(renewLease).toHaveBeenCalledTimes(1);

        finishOperation();

        let completed = false;

        void resultPromise.then(() => {
            completed = true;
        });

        await Promise.resolve();

        expect(completed).toBe(false);

        finishRenewal(true);

        await expect(resultPromise).resolves.toEqual({
            value: "published",
            leaseLost: false,
        });
    });
});
