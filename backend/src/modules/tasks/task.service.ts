import { AppError } from "../../utils/AppError.js";
import { taskRepository } from "./task.repository.js";

import type {
    CreateTaskData,
    UpdateTaskData,
} from "./task.repository.js";

import type {
    TaskPriority,
    TaskStatus,
} from "../../generated/prisma/client.js";

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

export interface CreateTaskInput {
    title: string;
    description?: string | null;
    status?: TaskStatus;
    priority?: TaskPriority;
    projectId?: string | null;
    parentTaskId?: string | null;
    dueDate?: Date | null;
    position?: number;
}

export interface UpdateTaskInput {
    title?: string;
    description?: string | null;
    status?: TaskStatus;
    priority?: TaskPriority;
    projectId?: string | null;
    parentTaskId?: string | null;
    dueDate?: Date | null;
    position?: number;
}

export interface ListTasksInput {
    page?: number;
    limit?: number;
    status?: TaskStatus;
    priority?: TaskPriority;
    projectId?: string | null;
    parentTaskId?: string | null;
    dueDateFrom?: Date;
    dueDateTo?: Date;
}

function validateTitle(title: string): string {
    const normalizedTitle = title.trim();

    if (!normalizedTitle) {
        throw new AppError("Task title cannot be empty", 400);
    }

    if (normalizedTitle.length > 200) {
        throw new AppError(
            "Task title cannot exceed 200 characters",
            400,
        );
    }

    return normalizedTitle;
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

function validateDate(
    date: Date | null | undefined,
    fieldName: string,
): void {
    if (
        date !== undefined &&
        date !== null &&
        (!(date instanceof Date) || Number.isNaN(date.getTime()))
    ) {
        throw new AppError(`Invalid task ${fieldName}`, 400);
    }
}

function validateDateRange(
    dueDateFrom?: Date,
    dueDateTo?: Date,
): void {
    validateDate(dueDateFrom, "due date start");
    validateDate(dueDateTo, "due date end");

    if (
        dueDateFrom &&
        dueDateTo &&
        dueDateFrom.getTime() > dueDateTo.getTime()
    ) {
        throw new AppError(
            "Due date start cannot be after due date end",
            400,
        );
    }
}

function validatePosition(
    position: number | undefined,
): void {
    if (
        position !== undefined &&
        (!Number.isSafeInteger(position) || position < 0)
    ) {
        throw new AppError(
            "Task position must be a non-negative integer",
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

export const taskService = {
    /**
     * Creates a task inside the authenticated user's workspace.
     */
    async create(
        workspaceId: string,
        input: CreateTaskInput,
    ) {
        const title = validateTitle(input.title);
        const description = validateDescription(input.description);

        validateDate(input.dueDate, "due date");
        validatePosition(input.position);

        const completedAt =
            input.status === "COMPLETED" ? new Date() : null;

        const data: CreateTaskData = {
            workspaceId,
            title,
            description,
            status: input.status,
            priority: input.priority,
            projectId: input.projectId,
            parentTaskId: input.parentTaskId,
            dueDate: input.dueDate,
            completedAt,
            position: input.position,
        };

        return taskRepository.create(data);
    },

    /**
     * Retrieves one active task from the workspace.
     */
    async getById(taskId: string, workspaceId: string) {
        const task = await taskRepository.findById(
            taskId,
            workspaceId,
        );

        if (!task) {
            throw new AppError("Task not found", 404);
        }

        return task;
    },

    /**
     * Lists active tasks with pagination and optional filters.
     */
    async list(
        workspaceId: string,
        input: ListTasksInput = {},
    ) {
        const { page, limit } = validatePagination(
            input.page,
            input.limit,
        );

        validateDateRange(input.dueDateFrom, input.dueDateTo);

        const result = await taskRepository.findMany({
            workspaceId,
            status: input.status,
            priority: input.priority,
            projectId: input.projectId,
            parentTaskId: input.parentTaskId,
            dueDateFrom: input.dueDateFrom,
            dueDateTo: input.dueDateTo,
            skip: (page - 1) * limit,
            take: limit,
        });

        return {
            tasks: result.tasks,
            pagination: {
                page,
                limit,
                total: result.total,
                totalPages: Math.ceil(result.total / limit),
            },
        };
    },

    /**
     * Updates an active task.
     */
    async update(
        taskId: string,
        workspaceId: string,
        input: UpdateTaskInput,
    ) {
        const data: UpdateTaskData = {};

        if (input.title !== undefined) {
            data.title = validateTitle(input.title);
        }

        if (input.description !== undefined) {
            data.description = validateDescription(input.description);
        }

        if (input.status !== undefined) {
            data.status = input.status;

            // Keep completion state consistent with task status.
            data.completedAt =
                input.status === "COMPLETED" ? new Date() : null;
        }

        if (input.priority !== undefined) {
            data.priority = input.priority;
        }

        if (input.projectId !== undefined) {
            data.projectId = input.projectId;
        }

        if (input.parentTaskId !== undefined) {
            data.parentTaskId = input.parentTaskId;
        }

        if (input.dueDate !== undefined) {
            validateDate(input.dueDate, "due date");
            data.dueDate = input.dueDate;
        }

        if (input.position !== undefined) {
            validatePosition(input.position);
            data.position = input.position;
        }

        if (Object.keys(data).length === 0) {
            throw new AppError(
                "At least one task field must be provided",
                400,
            );
        }

        const updatedTask = await taskRepository.update(
            taskId,
            workspaceId,
            data,
        );

        if (!updatedTask) {
            throw new AppError("Task not found", 404);
        }

        return updatedTask;
    },

    /**
     * Soft-deletes a task and promotes its direct subtasks.
     */
    async delete(taskId: string, workspaceId: string) {
        const deletedTask = await taskRepository.softDelete(
            taskId,
            workspaceId,
        );

        if (!deletedTask) {
            throw new AppError("Task not found", 404);
        }

        return deletedTask;
    },
};