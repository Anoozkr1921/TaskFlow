
import type { Request, Response, NextFunction } from "express";

import { AppError } from "../../utils/AppError.js";
import { projectService } from "./project.service.js";

import {
    projectIdSchema,
    createProjectSchema,
    updateProjectSchema,
    listProjectsQuerySchema,
} from "./project.validator.js";

function getWorkspaceId(req: Request): string {
    if (!req.user) {
        throw new AppError("Authentication required", 401);
    }

    return req.user.workspaceId;
}

export const projectController = {
    async create(req: Request, res: Response, next: NextFunction) {
        try {
            const workspaceId = getWorkspaceId(req);
            const input = createProjectSchema.parse(req.body);

            const project = await projectService.create(
                workspaceId,
                input,
            );

            res.status(201).json({
                success: true,
                message: "Project created successfully",
                data: project,
            });
        } catch (error) {
            next(error);
        }
    },

    async list(req: Request, res: Response, next: NextFunction) {
        try {
            const workspaceId = getWorkspaceId(req);
            const input = listProjectsQuerySchema.parse(req.query);

            const result = await projectService.list(
                workspaceId,
                input,
            );

            res.status(200).json({
                success: true,
                message: "Projects retrieved successfully",
                data: result,
            });
        } catch (error) {
            next(error);
        }
    },

    async getById(req: Request, res: Response, next: NextFunction) {
        try {
            const workspaceId = getWorkspaceId(req);
            const projectId = projectIdSchema.parse(req.params.projectId);

            const project = await projectService.getById(
                projectId,
                workspaceId,
            );

            res.status(200).json({
                success: true,
                message: "Project retrieved successfully",
                data: project,
            });
        } catch (error) {
            next(error);
        }
    },

    async update(req: Request, res: Response, next: NextFunction) {
        try {
            const workspaceId = getWorkspaceId(req);
            const projectId = projectIdSchema.parse(req.params.projectId);
            const input = updateProjectSchema.parse(req.body);

            const project = await projectService.update(
                projectId,
                workspaceId,
                input,
            );

            res.status(200).json({
                success: true,
                message: "Project updated successfully",
                data: project,
            });
        } catch (error) {
            next(error);
        }
    },

    async delete(req: Request, res: Response, next: NextFunction) {
        try {
            const workspaceId = getWorkspaceId(req);
            const projectId = projectIdSchema.parse(req.params.projectId);

            const project = await projectService.delete(
                projectId,
                workspaceId,
            );

            res.status(200).json({
                success: true,
                message: "Project deleted successfully",
                data: project,
            });
        } catch (error) {
            next(error);
        }
    },
};
