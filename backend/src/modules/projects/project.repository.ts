
import {
    Prisma,
    type Project,
    type ProjectStatus,
} from "../../generated/prisma/client.js";

import { prisma } from "../../config/database.js";

const TRANSACTION_OPTIONS = {
    maxWait: 10_000,
    timeout: 30_000,
} as const;

export interface CreateProjectData {
    workspaceId: string;
    name: string;
    description?: string | null;
    status?: ProjectStatus;
    startDate?: Date | null;
    dueDate?: Date | null;
}

export interface UpdateProjectData {
    name?: string;
    description?: string | null;
    status?: ProjectStatus;
    startDate?: Date | null;
    dueDate?: Date | null;
}

export interface FindProjectsOptions {
    workspaceId: string;
    status?: ProjectStatus;
    skip: number;
    take: number;
}

export interface FindProjectsResult {
    projects: Project[];
    total: number;
}

export const projectRepository = {
    /**
     * Creates a project inside the specified workspace.
     */
    async create(data: CreateProjectData): Promise<Project> {
        return prisma.project.create({
            data: {
                workspaceId: data.workspaceId,
                name: data.name,
                description: data.description ?? null,
                status: data.status ?? "ACTIVE",
                startDate: data.startDate ?? null,
                dueDate: data.dueDate ?? null,
            },
        });
    },

    /**
     * Finds an active project belonging to the specified workspace.
     */
    async findById(
        projectId: string,
        workspaceId: string,
    ): Promise<Project | null> {
        return prisma.project.findFirst({
            where: {
                id: projectId,
                workspaceId,
                deletedAt: null,
            },
        });
    },

    /**
     * Lists active projects belonging to a workspace.
     */
    async findMany(
        options: FindProjectsOptions,
    ): Promise<FindProjectsResult> {
        const where: Prisma.ProjectWhereInput = {
            workspaceId: options.workspaceId,
            deletedAt: null,
            ...(options.status !== undefined
                ? { status: options.status }
                : {}),
        };

        const [projects, total] = await Promise.all([
            prisma.project.findMany({
                where,
                skip: options.skip,
                take: options.take,
                orderBy: [
                    { createdAt: "desc" },
                    { id: "desc" },
                ],
            }),

            prisma.project.count({
                where,
            }),
        ]);

        return {
            projects,
            total,
        };
    },

    /**
     * Updates an active project inside the specified workspace.
     *
     * Returns null if the project does not exist or is deleted.
     */
    async update(
        projectId: string,
        workspaceId: string,
        data: UpdateProjectData,
    ): Promise<Project | null> {
        const updateData: Prisma.ProjectUpdateManyMutationInput = {};

        if (data.name !== undefined) {
            updateData.name = data.name;
        }

        if (data.description !== undefined) {
            updateData.description = data.description;
        }

        if (data.status !== undefined) {
            updateData.status = data.status;
        }

        if (data.startDate !== undefined) {
            updateData.startDate = data.startDate;
        }

        if (data.dueDate !== undefined) {
            updateData.dueDate = data.dueDate;
        }

        return prisma.$transaction(async (tx) => {
            const result = await tx.project.updateMany({
                where: {
                    id: projectId,
                    workspaceId,
                    deletedAt: null,
                },
                data: updateData,
            });

            if (result.count !== 1) {
                return null;
            }

            return tx.project.findFirst({
                where: {
                    id: projectId,
                    workspaceId,
                    deletedAt: null,
                },
            });
        }, TRANSACTION_OPTIONS);
    },

    /**
     * Soft-deletes a project and detaches all associated tasks.
     *
     * The workspace advisory lock serializes this operation
     * with task hierarchy mutations.
     *
     * Tasks and subtasks are preserved.
     */
    async softDelete(
        projectId: string,
        workspaceId: string,
    ): Promise<Project | null> {
        return prisma.$transaction(async (tx) => {
            // Acquire the same advisory lock used by the
            // database integrity triggers.
            await tx.$queryRaw<{ locked: boolean }[]>`
            WITH lock_result AS MATERIALIZED (
                SELECT pg_advisory_xact_lock(
                    hashtextextended(${workspaceId}::text, 0)
                )
            )
            SELECT TRUE AS locked
            FROM lock_result
        `;

            // Find the active project after acquiring the lock.
            const project = await tx.project.findFirst({
                where: {
                    id: projectId,
                    workspaceId,
                    deletedAt: null,
                },
            });

            if (!project) {
                return null;
            }

            // Detach ALL associated tasks, including soft-deleted
            // tasks, because the database trigger checks all tasks.
            await tx.task.updateMany({
                where: {
                    workspaceId,
                    projectId,
                },
                data: {
                    projectId: null,
                },
            });

            // Soft-delete the project.
            const result = await tx.project.updateMany({
                where: {
                    id: projectId,
                    workspaceId,
                    deletedAt: null,
                },
                data: {
                    deletedAt: new Date(),
                },
            });

            if (result.count !== 1) {
                throw new Error(
                    "Project soft-deletion failed unexpectedly",
                );
            }

            // Return the soft-deleted project.
            return tx.project.findFirst({
                where: {
                    id: projectId,
                    workspaceId,
                },
            });
        }, TRANSACTION_OPTIONS);
    },
};
