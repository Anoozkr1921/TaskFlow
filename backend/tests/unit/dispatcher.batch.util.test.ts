
import { describe, expect, it } from "@jest/globals";

import { processWithConcurrency } from "../../src/modules/outbox-dispatcher/dispatcher.batch.util.js";

describe("Dispatcher Batch Utility Unit Tests", () => {
    it("should process all items", async () => {
        const items = [1, 2, 3, 4, 5];

        const results = await processWithConcurrency(
            items,
            2,
            async (item) => item * 2,
        );

        expect(results).toEqual([2, 4, 6, 8, 10]);
    });

    it("should never exceed the configured concurrency", async () => {
        const items = [1, 2, 3, 4, 5, 6];

        let activeWorkers = 0;
        let maximumWorkers = 0;

        await processWithConcurrency(
            items,
            2,
            async (item) => {
                activeWorkers++;

                maximumWorkers = Math.max(
                    maximumWorkers,
                    activeWorkers,
                );

                await Promise.resolve();

                activeWorkers--;

                return item;
            },
        );

        expect(maximumWorkers).toBeLessThanOrEqual(2);
        expect(maximumWorkers).toBe(2);
    });

    it("should preserve the original result order", async () => {
        const items = [1, 2, 3, 4];

        const results = await processWithConcurrency(
            items,
            3,
            async (item) => {
                await new Promise((resolve) =>
                    setTimeout(resolve, (5 - item) * 10),
                );

                return item * 10;
            },
        );

        expect(results).toEqual([10, 20, 30, 40]);
    });

    it("should return an empty array when there are no items", async () => {
        const results = await processWithConcurrency(
            [],
            5,
            async (item: number) => item * 2,
        );

        expect(results).toEqual([]);
    });

    it("should reject invalid concurrency values", async () => {
        await expect(
            processWithConcurrency([1, 2, 3], 0, async (item) => item),
        ).rejects.toThrow("Concurrency must be a positive integer");

        await expect(
            processWithConcurrency([1, 2, 3], 1.5, async (item) => item),
        ).rejects.toThrow("Concurrency must be a positive integer");
    });

    it("should continue processing remaining items when processor handles an error", async () => {
        const items = [1, 2, 3, 4, 5];

        const processedItems: number[] = [];

        const results = await processWithConcurrency(
            items,
            2,
            async (item) => {
                try {
                    if (item === 2) {
                        throw new Error("Processing failed");
                    }

                    processedItems.push(item);
                    return item * 2;
                } catch {
                    processedItems.push(item);
                    return -1;
                }
            },
        );

        expect(results).toEqual([2, -1, 6, 8, 10]);
        expect(processedItems).toHaveLength(5);
    });

    it("should reject when a processor error is not handled", async () => {
        const items = [1, 2, 3];

        await expect(
            processWithConcurrency(
                items,
                2,
                async (item) => {
                    if (item === 2) {
                        throw new Error("Unexpected failure");
                    }

                    return item * 2;
                },
            ),
        ).rejects.toThrow("Unexpected failure");
    });

});
