
import { afterEach, describe, expect, it, jest } from "@jest/globals";

import { schedulerRepository } from "../../src/modules/scheduler/scheduler.repository.js";
import { schedulerService } from "../../src/modules/scheduler/scheduler.service.js";

describe("Scheduler Service Unit Tests", () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe("runScheduler()", () => {
        it("should recover expired jobs, schedule initial jobs and retry jobs", async () => {
            const recoveredResult = {
                processedCount: 2,
                retriedCount: 1,
                deadLetteredCount: 1,
                cancelledCount: 0,
                jobIds: ["job-8", "job-9"],
            };

            const scheduledResult = {
                processedCount: 4,
                cancelledCount: 0,
                jobIds: ["job-1", "job-2", "job-3", "job-4"],
            };

            const retriedResult = {
                processedCount: 3,
                cancelledCount: 0,
                jobIds: ["job-5", "job-6", "job-7"],
            };

            const recoverExpiredLeasesSpy = jest
                .spyOn(schedulerRepository, "recoverExpiredLeases")
                .mockResolvedValue(recoveredResult);

            const scheduleDueJobsSpy = jest
                .spyOn(schedulerRepository, "scheduleDueJobs")
                .mockResolvedValue(scheduledResult);

            const scheduleDueRetriesSpy = jest
                .spyOn(schedulerRepository, "scheduleDueRetries")
                .mockResolvedValue(retriedResult);

            const result = await schedulerService.runScheduler(10);

            expect(recoverExpiredLeasesSpy).toHaveBeenCalledTimes(1);
            expect(recoverExpiredLeasesSpy).toHaveBeenCalledWith(10);

            expect(scheduleDueJobsSpy).toHaveBeenCalledTimes(1);
            expect(scheduleDueJobsSpy).toHaveBeenCalledWith(10);

            expect(scheduleDueRetriesSpy).toHaveBeenCalledTimes(1);
            expect(scheduleDueRetriesSpy).toHaveBeenCalledWith(10);

            expect(result).toEqual({
                recoveredJobs: recoveredResult,
                scheduledJobs: scheduledResult,
                retriedJobs: retriedResult,
                totalProcessed: 9,
            });
        });

        it("should include cancelled jobs in totalProcessed", async () => {
            jest.spyOn(schedulerRepository, "recoverExpiredLeases")
                .mockResolvedValue({
                    processedCount: 2,
                    retriedCount: 1,
                    deadLetteredCount: 0,
                    cancelledCount: 1,
                    jobIds: ["job-1", "job-2"],
                });

            jest.spyOn(schedulerRepository, "scheduleDueJobs")
                .mockResolvedValue({
                    processedCount: 3,
                    cancelledCount: 2,
                    jobIds: ["job-3", "job-4", "job-5"],
                });

            jest.spyOn(schedulerRepository, "scheduleDueRetries")
                .mockResolvedValue({
                    processedCount: 1,
                    cancelledCount: 1,
                    jobIds: ["job-6"],
                });

            const result = await schedulerService.runScheduler(10);

            // Recovery: 2 + scheduled: 3 + scheduled cancellations: 2
            // + retries: 1 + retry cancellations: 1 = 9.
            expect(result.totalProcessed).toBe(9);
        });

        it("should return zero when no jobs are due", async () => {
            const emptyRecoveryResult = {
                processedCount: 0,
                retriedCount: 0,
                deadLetteredCount: 0,
                cancelledCount: 0,
                jobIds: [],
            };

            const emptyResult = {
                processedCount: 0,
                cancelledCount: 0,
                jobIds: [],
            };

            jest.spyOn(schedulerRepository, "recoverExpiredLeases")
                .mockResolvedValue(emptyRecoveryResult);

            jest.spyOn(schedulerRepository, "scheduleDueJobs")
                .mockResolvedValue(emptyResult);

            jest.spyOn(schedulerRepository, "scheduleDueRetries")
                .mockResolvedValue(emptyResult);

            const result = await schedulerService.runScheduler(10);

            expect(result.totalProcessed).toBe(0);
            expect(result.recoveredJobs.processedCount).toBe(0);
            expect(result.scheduledJobs.processedCount).toBe(0);
            expect(result.retriedJobs.processedCount).toBe(0);
        });

        it("should not schedule jobs or retries if lease recovery fails", async () => {
            const error = new Error("Lease recovery failed");

            jest.spyOn(schedulerRepository, "recoverExpiredLeases")
                .mockRejectedValue(error);

            const scheduleDueJobsSpy = jest.spyOn(
                schedulerRepository,
                "scheduleDueJobs",
            );

            const scheduleDueRetriesSpy = jest.spyOn(
                schedulerRepository,
                "scheduleDueRetries",
            );

            await expect(
                schedulerService.runScheduler(10),
            ).rejects.toThrow("Lease recovery failed");

            expect(scheduleDueJobsSpy).not.toHaveBeenCalled();
            expect(scheduleDueRetriesSpy).not.toHaveBeenCalled();
        });

        it("should not schedule retries if initial scheduling fails", async () => {
            const error = new Error("Initial scheduling failed");

            jest.spyOn(schedulerRepository, "recoverExpiredLeases")
                .mockResolvedValue({
                    processedCount: 0,
                    retriedCount: 0,
                    deadLetteredCount: 0,
                    cancelledCount: 0,
                    jobIds: [],
                });

            jest.spyOn(schedulerRepository, "scheduleDueJobs")
                .mockRejectedValue(error);

            const scheduleDueRetriesSpy = jest.spyOn(
                schedulerRepository,
                "scheduleDueRetries",
            );

            await expect(
                schedulerService.runScheduler(10),
            ).rejects.toThrow("Initial scheduling failed");

            expect(scheduleDueRetriesSpy).not.toHaveBeenCalled();
        });

        it("should propagate errors when retry scheduling fails", async () => {
            const error = new Error("Retry scheduling failed");

            jest.spyOn(schedulerRepository, "recoverExpiredLeases")
                .mockResolvedValue({
                    processedCount: 0,
                    retriedCount: 0,
                    deadLetteredCount: 0,
                    cancelledCount: 0,
                    jobIds: [],
                });

            jest.spyOn(schedulerRepository, "scheduleDueJobs")
                .mockResolvedValue({
                    processedCount: 2,
                    cancelledCount: 0,
                    jobIds: ["job-1", "job-2"],
                });

            jest.spyOn(schedulerRepository, "scheduleDueRetries")
                .mockRejectedValue(error);

            await expect(
                schedulerService.runScheduler(10),
            ).rejects.toThrow("Retry scheduling failed");
        });

        it("should pass the same batch size to all repository methods", async () => {
            const batchSize = 25;

            const recoverExpiredLeasesSpy = jest
                .spyOn(schedulerRepository, "recoverExpiredLeases")
                .mockResolvedValue({
                    processedCount: 0,
                    retriedCount: 0,
                    deadLetteredCount: 0,
                    cancelledCount: 0,
                    jobIds: [],
                });

            const scheduleDueJobsSpy = jest
                .spyOn(schedulerRepository, "scheduleDueJobs")
                .mockResolvedValue({
                    processedCount: 1,
                    cancelledCount: 0,
                    jobIds: ["job-1"],
                });

            const scheduleDueRetriesSpy = jest
                .spyOn(schedulerRepository, "scheduleDueRetries")
                .mockResolvedValue({
                    processedCount: 2,
                    cancelledCount: 0,
                    jobIds: ["job-2", "job-3"],
                });

            await schedulerService.runScheduler(batchSize);

            expect(recoverExpiredLeasesSpy).toHaveBeenCalledWith(batchSize);
            expect(scheduleDueJobsSpy).toHaveBeenCalledWith(batchSize);
            expect(scheduleDueRetriesSpy).toHaveBeenCalledWith(batchSize);
        });
    });
});
