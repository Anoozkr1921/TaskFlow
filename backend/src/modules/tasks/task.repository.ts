import {
    Prisma,
    type Task,
    type TaskPriority,
    type TaskStatus,
} from "../../generated/prisma/client.js";

import { prisma } from "../../config/database.js";

const TRANSACTION_OPTIONS = {
    maxWait: 10_000,
    timeout: 30_000,
} as const;

export interface CreateTaskData {
    workspaceId: string;
    title: string;
    description?: string | null;
    status?: TaskStatus;
    priority?: TaskPriority;
    projectId?: string | null;
    parentTaskId?: string | null;
    dueDate?: Date | null;
    completedAt?: Date | null;
    position?: number;
}

export interface UpdateTaskData {
    title?: string;
    description?: string | null;
    status?: TaskStatus;
    priority?: TaskPriority;
    projectId?: string | null;
    parentTaskId?: string | null;
    dueDate?: Date | null;
    position?: number;
    completedAt?: Date | null;
}

export interface FindTasksOptions {
    workspaceId: string;
    status?: TaskStatus;
    priority?: TaskPriority;
    projectId?: string | null;
    parentTaskId?: string | null;
    dueDateFrom?: Date;
    dueDateTo?: Date;
    skip: number;
    take: number;
}

export interface FindTasksResult {
    tasks: Task[];
    total: number;
}

async function acquireWorkspaceLock(
    tx: Prisma.TransactionClient,
    workspaceId: string,
): Promise<void> {
    await tx.$queryRaw<{ locked: boolean }[]>`
        WITH lock_result AS MATERIALIZED (
            SELECT pg_advisory_xact_lock(
                hashtextextended(${workspaceId}::text, 0)
            )
        )
        SELECT TRUE AS locked
        FROM lock_result
    `;
}

export const taskRepository = {
    /**
     * Creates a task inside the specified workspace.
     *
     * Hierarchy-related integrity is protected by the
     * workspace advisory lock and database triggers.
     */
    async create(data: CreateTaskData): Promise<Task> {
        return prisma.$transaction(async (tx) => {
            await acquireWorkspaceLock(tx, data.workspaceId);

            return tx.task.create({
                data: {
                    workspaceId: data.workspaceId,
                    title: data.title,
                    description: data.description ?? null,
                    status: data.status ?? "TODO",
                    priority: data.priority ?? "MEDIUM",
                    projectId: data.projectId ?? null,
                    parentTaskId: data.parentTaskId ?? null,
                    dueDate: data.dueDate ?? null,
                    completedAt: data.completedAt ?? null,
                    position: data.position ?? 0,
                },
            });
        }, TRANSACTION_OPTIONS);
    },

    /**
     * Finds an active task belonging to the specified workspace.
     */
    async findById(
        taskId: string,
        workspaceId: string,
    ): Promise<Task | null> {
        return prisma.task.findFirst({
            where: {
                id: taskId,
                workspaceId,
                deletedAt: null,
            },
        });
    },

    /**
     * Lists active tasks belonging to a workspace.
     */
    async findMany(
        options: FindTasksOptions,
    ): Promise<FindTasksResult> {
        const where: Prisma.TaskWhereInput = {
            workspaceId: options.workspaceId,
            deletedAt: null,

            ...(options.status !== undefined
                ? { status: options.status }
                : {}),

            ...(options.priority !== undefined
                ? { priority: options.priority }
                : {}),

            ...(options.projectId !== undefined
                ? { projectId: options.projectId }
                : {}),

            ...(options.parentTaskId !== undefined
                ? { parentTaskId: options.parentTaskId }
                : {}),

            ...(options.dueDateFrom !== undefined ||
                options.dueDateTo !== undefined
                ? {
                    dueDate: {
                        ...(options.dueDateFrom !== undefined
                            ? { gte: options.dueDateFrom }
                            : {}),
                        ...(options.dueDateTo !== undefined
                            ? { lte: options.dueDateTo }
                            : {}),
                    },
                }
                : {}),
        };

        const [tasks, total] = await Promise.all([
            prisma.task.findMany({
                where,
                skip: options.skip,
                take: options.take,
                orderBy: [
                    { position: "asc" },
                    { createdAt: "desc" },
                    { id: "desc" },
                ],
            }),

            prisma.task.count({
                where,
            }),
        ]);

        return {
            tasks,
            total,
        };
    },

    /**
     * Updates an active task.
     *
     * Hierarchy and project association changes are serialized
     * using the workspace advisory transaction lock.
     */
    async update(
        taskId: string,
        workspaceId: string,
        data: UpdateTaskData,
    ): Promise<Task | null> {
        const updateData: Prisma.TaskUncheckedUpdateManyInput = {};

        if (data.title !== undefined) {
            updateData.title = data.title;
        }

        if (data.description !== undefined) {
            updateData.description = data.description;
        }

        if (data.status !== undefined) {
            updateData.status = data.status;
        }

        if (data.priority !== undefined) {
            updateData.priority = data.priority;
        }

        if (data.projectId !== undefined) {
            updateData.projectId = data.projectId;
        }

        if (data.parentTaskId !== undefined) {
            updateData.parentTaskId = data.parentTaskId;
        }

        if (data.dueDate !== undefined) {
            updateData.dueDate = data.dueDate;
        }

        if (data.position !== undefined) {
            updateData.position = data.position;
        }

        if (data.completedAt !== undefined) {
            updateData.completedAt = data.completedAt;
        }

        const requiresHierarchyLock =
            data.projectId !== undefined ||
            data.parentTaskId !== undefined;

        return prisma.$transaction(async (tx) => {
            if (requiresHierarchyLock) {
                await acquireWorkspaceLock(tx, workspaceId);
            }

            const result = await tx.task.updateMany({
                where: {
                    id: taskId,
                    workspaceId,
                    deletedAt: null,
                },
                data: updateData,
            });

            if (result.count !== 1) {
                return null;
            }

            return tx.task.findFirst({
                where: {
                    id: taskId,
                    workspaceId,
                    deletedAt: null,
                },
            });
        }, TRANSACTION_OPTIONS);
    },

    /**
     * Soft-deletes a task and promotes its direct subtasks
     * to the deleted task's parent level.
     *
     * All hierarchy changes happen atomically.
     */
    async softDelete(
        taskId: string,
        workspaceId: string,
    ): Promise<Task | null> {
        return prisma.$transaction(async (tx) => {
            await acquireWorkspaceLock(tx, workspaceId);

            const task = await tx.task.findFirst({
                where: {
                    id: taskId,
                    workspaceId,
                    deletedAt: null,
                },
            });

            if (!task) {
                return null;
            }

            // Promote direct children to the deleted task's
            // parent level. Deeper descendants remain unchanged.
            await tx.task.updateMany({
                where: {
                    workspaceId,
                    parentTaskId: taskId,
                },
                data: {
                    parentTaskId: task.parentTaskId,
                },
            });

            // Soft-delete the original task.
            const result = await tx.task.updateMany({
                where: {
                    id: taskId,
                    workspaceId,
                    deletedAt: null,
                },
                data: {
                    deletedAt: new Date(),
                },
            });

            if (result.count !== 1) {
                throw new Error(
                    "Task soft-deletion failed unexpectedly",
                );
            }

            return tx.task.findFirst({
                where: {
                    id: taskId,
                    workspaceId,
                },
            });
        }, TRANSACTION_OPTIONS);
    },
};