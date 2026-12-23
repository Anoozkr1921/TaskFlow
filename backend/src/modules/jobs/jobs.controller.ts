import type { Request, Response, NextFunction } from "express";

import { AppError } from "../../utils/AppError.js";
import { jobRepository } from "./job.repository.js";
import { jobIdSchema } from "./job.validator.js";

export const jobsController = {
    async cancel(req: Request, res: Response, next: NextFunction) {
        try {
            const jobId = jobIdSchema.parse(req.params.jobId);

            if (!req.user) {
                throw new AppError("Authentication required", 401);
            }

            const result = await jobRepository.requestCancellation(
                jobId,
                req.user.userId,
            );

            if (!result) {
                throw new AppError("Job not found", 404);
            }

            switch (result.status) {
                case "CANCELLED":
                    res.status(200).json({
                        success: true,
                        message: "Job cancelled successfully",
                        data: {
                            jobId: result.jobId,
                            status: result.status,
                            finishedAt: result.finishedAt,
                        },
                    });
                    return;

                case "CANCELLATION_REQUESTED":
                    res.status(202).json({
                        success: true,
                        message: "Job cancellation requested",
                        data: {
                            jobId: result.jobId,
                            status: result.status,
                            requestedAt: result.requestedAt,
                        },
                    });
                    return;

                case "ALREADY_CANCELLED":
                    res.status(200).json({
                        success: true,
                        message: "Job is already cancelled",
                        data: {
                            jobId: result.jobId,
                            status: "CANCELLED",
                            finishedAt: result.finishedAt,
                        },
                    });
                    return;

                case "NOT_CANCELLABLE":
                    throw new AppError(
                        `Job cannot be cancelled because its status is ${result.currentStatus}`,
                        409,
                    );
            }
        } catch (error) {
            next(error);
        }
    },
};