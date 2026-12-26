
import { AppError } from "../../utils/AppError.js";
import { projectRepository } from "./project.repository.js";

import type {
    CreateProjectData,
    UpdateProjectData,
} from "./project.repository.js";

import type { ProjectStatus } from "../../generated/prisma/client.js";

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export interface CreateProjectInput {
    name: string;
    description?: string | null;
    status?: ProjectStatus;
    startDate?: Date | null;
    dueDate?: Date | null;
}

export interface UpdateProjectInput {
    name?: string;
    description?: string | null;
    status?: ProjectStatus;
    startDate?: Date | null;
    dueDate?: Date | null;
}

export interface ListProjectsInput {
    page?: number;
    limit?: number;
    status?: ProjectStatus;
}

function validateName(name: string): string {
    const normalizedName = name.trim();

    if (!normalizedName) {
        throw new AppError("Project name cannot be empty", 400);
    }

    if (normalizedName.length > 150) {
        throw new AppError(
            "Project name cannot exceed 150 characters",
            400,
        );
    }

    return normalizedName;
}

function validateDescription(
    description: string | null | undefined,
): string | null | undefined {
    if (description === undefined || description === null) {
        return description;
    }

    const normalizedDescription = description.trim();

    return normalizedDescription || null;
}

function validateDateRange(
    startDate?: Date | null,
    dueDate?: Date | null,
): void {
    if (
        startDate !== undefined &&
        startDate !== null &&
        Number.isNaN(startDate.getTime())
    ) {
        throw new AppError("Invalid project start date", 400);
    }

    if (
        dueDate !== undefined &&
        dueDate !== null &&
        Number.isNaN(dueDate.getTime())
    ) {
        throw new AppError("Invalid project due date", 400);
    }

    if (
        startDate &&
        dueDate &&
        startDate.getTime() > dueDate.getTime()
    ) {
        throw new AppError(
            "Project start date cannot be after its due date",
            400,
        );
    }
}

function validatePagination(
    page: number | undefined,
    limit: number | undefined,
): { page: number; limit: number } {
    const normalizedPage = page ?? DEFAULT_PAGE;
    const normalizedLimit = limit ?? DEFAULT_LIMIT;

    if (
        !Number.isSafeInteger(normalizedPage) ||
        normalizedPage < 1
    ) {
        throw new AppError("Page must be a positive integer", 400);
    }

    if (
        !Number.isSafeInteger(normalizedLimit) ||
        normalizedLimit < 1 ||
        normalizedLimit > MAX_LIMIT
    ) {
        throw new AppError(
            `Limit must be between 1 and ${MAX_LIMIT}`,
            400,
        );
    }

    const skip = (normalizedPage - 1) * normalizedLimit;

    if (!Number.isSafeInteger(skip)) {
        throw new AppError("Pagination offset is too large", 400);
    }

    return {
        page: normalizedPage,
        limit: normalizedLimit,
    };
}

export const projectService = {
    /**
     * Creates a project in the authenticated user's workspace.
     */
    async create(
        workspaceId: string,
        input: CreateProjectInput,
    ) {
        const name = validateName(input.name);
        const description = validateDescription(input.description);

        validateDateRange(input.startDate, input.dueDate);

        const data: CreateProjectData = {
            workspaceId,
            name,
            description,
            status: input.status,
            startDate: input.startDate,
            dueDate: input.dueDate,
        };

        return projectRepository.create(data);
    },

    /**
     * Retrieves one active project from the workspace.
     */
    async getById(projectId: string, workspaceId: string) {
        const project = await projectRepository.findById(
            projectId,
            workspaceId,
        );

        if (!project) {
            throw new AppError("Project not found", 404);
        }

        return project;
    },

    /**
     * Lists active projects with pagination and optional status filtering.
     */
    async list(
        workspaceId: string,
        input: ListProjectsInput = {},
    ) {
        const { page, limit } = validatePagination(
            input.page,
            input.limit,
        );

        const skip = (page - 1) * limit;

        const result = await projectRepository.findMany({
            workspaceId,
            status: input.status,
            skip,
            take: limit,
        });

        return {
            projects: result.projects,
            pagination: {
                page,
                limit,
                total: result.total,
                totalPages: Math.ceil(result.total / limit),
            },
        };
    },

    /**
     * Updates an active project.
     */
    async update(
        projectId: string,
        workspaceId: string,
        input: UpdateProjectInput,
    ) {
        const data: UpdateProjectData = {};

        if (input.name !== undefined) {
            data.name = validateName(input.name);
        }

        if (input.description !== undefined) {
            data.description = validateDescription(input.description);
        }

        if (input.status !== undefined) {
            data.status = input.status;
        }

        if (input.startDate !== undefined) {
            data.startDate = input.startDate;
        }

        if (input.dueDate !== undefined) {
            data.dueDate = input.dueDate;
        }

        if (Object.keys(data).length === 0) {
            throw new AppError(
                "At least one project field must be provided",
                400,
            );
        }

        // Read the existing project to validate the complete
        // date range, including fields omitted from this update.
        const existingProject = await projectRepository.findById(
            projectId,
            workspaceId,
        );

        if (!existingProject) {
            throw new AppError("Project not found", 404);
        }

        const effectiveStartDate =
            data.startDate !== undefined
                ? data.startDate
                : existingProject.startDate;

        const effectiveDueDate =
            data.dueDate !== undefined
                ? data.dueDate
                : existingProject.dueDate;

        validateDateRange(effectiveStartDate, effectiveDueDate);

        const updatedProject = await projectRepository.update(
            projectId,
            workspaceId,
            data,
        );

        if (!updatedProject) {
            throw new AppError("Project not found", 404);
        }

        return updatedProject;
    },

    /**
     * Soft-deletes a project and preserves its tasks.
     */
    async delete(projectId: string, workspaceId: string) {
        const deletedProject = await projectRepository.softDelete(
            projectId,
            workspaceId,
        );

        if (!deletedProject) {
            throw new AppError("Project not found", 404);
        }

        return deletedProject;
    },
};
