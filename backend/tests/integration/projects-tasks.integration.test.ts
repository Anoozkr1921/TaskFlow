
import { randomUUID } from "node:crypto";
import {
    afterAll,
    beforeAll,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";

import { prisma } from "../../src/config/database.js";
import {
    TaskPriority,
    TaskStatus,
} from "../../src/generated/prisma/enums.js";
import {
    cleanupTestDatabase,
    createTestEmail,
} from "../helpers/test-db.js";

jest.setTimeout(30_000);

const TEST_PREFIX = "integration-projects-tasks-";

describe("Projects and Tasks database integration", () => {
    let workspaceId: string;
    let secondWorkspaceId: string;

    const createProject = (
        targetWorkspaceId: string,
        name = "Integration Test Project"
    ) =>
        prisma.project.create({
            data: {
                workspaceId: targetWorkspaceId,
                name,
            },
        });

    const createTask = (
        targetWorkspaceId: string,
        options: {
            title?: string;
            projectId?: string | null;
            parentTaskId?: string | null;
            status?: TaskStatus;
            priority?: TaskPriority;
            completedAt?: Date | null;
            position?: number;
        } = {}
    ) =>
        prisma.task.create({
            data: {
                workspaceId: targetWorkspaceId,
                title: options.title ?? "Integration Test Task",
                ...(options.projectId !== undefined
                    ? { projectId: options.projectId }
                    : {}),
                ...(options.parentTaskId !== undefined
                    ? { parentTaskId: options.parentTaskId }
                    : {}),
                ...(options.status !== undefined
                    ? { status: options.status }
                    : {}),
                ...(options.priority !== undefined
                    ? { priority: options.priority }
                    : {}),
                ...(options.completedAt !== undefined
                    ? { completedAt: options.completedAt }
                    : {}),
                ...(options.position !== undefined
                    ? { position: options.position }
                    : {}),
            },
        });

    beforeAll(async () => {
        await cleanupTestDatabase(TEST_PREFIX);

        const firstUser = await prisma.user.create({
            data: {
                name: "Projects Integration User",
                email: createTestEmail(TEST_PREFIX),
                passwordHash: "integration-test-password-hash",
            },
        });

        const secondUser = await prisma.user.create({
            data: {
                name: "Projects Integration User Two",
                email: createTestEmail(TEST_PREFIX),
                passwordHash: "integration-test-password-hash",
            },
        });

        const firstWorkspace = await prisma.workspace.create({
            data: {
                ownerId: firstUser.id,
                name: "First Integration Workspace",
            },
        });

        const secondWorkspace = await prisma.workspace.create({
            data: {
                ownerId: secondUser.id,
                name: "Second Integration Workspace",
            },
        });

        workspaceId = firstWorkspace.id;
        secondWorkspaceId = secondWorkspace.id;
    }, 30_000);

    afterAll(async () => {
        try {
            await cleanupTestDatabase(TEST_PREFIX);
        } finally {
            await prisma.$disconnect();
        }
    }, 30_000);

    describe("Project and Task creation", () => {
        it("creates a project and tasks inside the same workspace", async () => {
            const project = await createProject(workspaceId);

            const parentTask = await createTask(workspaceId, {
                projectId: project.id,
                title: "Parent Task",
            });

            const childTask = await createTask(workspaceId, {
                projectId: project.id,
                parentTaskId: parentTask.id,
                title: "Child Task",
            });

            expect(project.workspaceId).toBe(workspaceId);
            expect(parentTask.projectId).toBe(project.id);
            expect(childTask.projectId).toBe(project.id);
            expect(childTask.parentTaskId).toBe(parentTask.id);
        });

        it("allows a task without a project or parent", async () => {
            const task = await createTask(workspaceId);

            expect(task.projectId).toBeNull();
            expect(task.parentTaskId).toBeNull();
        });

        it("rejects a task referencing a project from another workspace", async () => {
            const foreignProject = await createProject(secondWorkspaceId);

            await expect(
                createTask(workspaceId, {
                    projectId: foreignProject.id,
                })
            ).rejects.toThrow();
        });

        it("rejects a task referencing a parent from another workspace", async () => {
            const foreignParent = await createTask(secondWorkspaceId);

            await expect(
                createTask(workspaceId, {
                    parentTaskId: foreignParent.id,
                })
            ).rejects.toThrow();
        });
    });

    describe("Task hierarchy integrity", () => {
        it("rejects a task referencing itself as its parent", async () => {
            const taskId = randomUUID();

            await expect(
                prisma.task.create({
                    data: {
                        id: taskId,
                        workspaceId,
                        title: "Self Referencing Task",
                        parentTaskId: taskId,
                    },
                })
            ).rejects.toThrow();
        });

        it("rejects a hierarchy cycle", async () => {
            const parent = await createTask(workspaceId, {
                title: "Cycle Parent",
            });

            const child = await createTask(workspaceId, {
                title: "Cycle Child",
                parentTaskId: parent.id,
            });

            // Attempt to make the original parent a child of its own child.
            await expect(
                prisma.task.update({
                    where: { id: parent.id },
                    data: {
                        parentTaskId: child.id,
                    },
                })
            ).rejects.toThrow();

            // Verify the failed operation did not modify the hierarchy.
            const unchangedParent = await prisma.task.findUniqueOrThrow({
                where: { id: parent.id },
            });

            expect(unchangedParent.parentTaskId).toBeNull();
        });

        it("rejects a parent and child belonging to different projects", async () => {
            const firstProject = await createProject(
                workspaceId,
                "First Hierarchy Project"
            );

            const secondProject = await createProject(
                workspaceId,
                "Second Hierarchy Project"
            );

            const parent = await createTask(workspaceId, {
                projectId: firstProject.id,
            });

            await expect(
                createTask(workspaceId, {
                    projectId: secondProject.id,
                    parentTaskId: parent.id,
                })
            ).rejects.toThrow();
        });

        it("rejects changing a parent's project when its children would become inconsistent", async () => {
            const firstProject = await createProject(
                workspaceId,
                "Parent Original Project"
            );

            const secondProject = await createProject(
                workspaceId,
                "Parent New Project"
            );

            const parent = await createTask(workspaceId, {
                projectId: firstProject.id,
            });

            await createTask(workspaceId, {
                projectId: firstProject.id,
                parentTaskId: parent.id,
            });

            await expect(
                prisma.task.update({
                    where: { id: parent.id },
                    data: {
                        projectId: secondProject.id,
                    },
                })
            ).rejects.toThrow();
        });
    });

    describe("Soft deletion safeguards", () => {
        it("rejects soft-deleting a project while tasks remain attached", async () => {
            const project = await createProject(workspaceId);

            const task = await createTask(workspaceId, {
                projectId: project.id,
            });

            await expect(
                prisma.project.update({
                    where: { id: project.id },
                    data: {
                        deletedAt: new Date(),
                    },
                })
            ).rejects.toThrow();

            // Detaching the task should allow the project to be soft-deleted.
            await prisma.task.update({
                where: { id: task.id },
                data: {
                    projectId: null,
                },
            });

            const deletedProject = await prisma.project.update({
                where: { id: project.id },
                data: {
                    deletedAt: new Date(),
                },
            });

            expect(deletedProject.deletedAt).not.toBeNull();
        });

        it("rejects soft-deleting a task while direct subtasks remain attached", async () => {
            const parent = await createTask(workspaceId, {
                title: "Task To Delete",
            });

            const child = await createTask(workspaceId, {
                title: "Child To Promote",
                parentTaskId: parent.id,
            });

            await expect(
                prisma.task.update({
                    where: { id: parent.id },
                    data: {
                        deletedAt: new Date(),
                    },
                })
            ).rejects.toThrow();

            // Promote the direct child to the deleted task's parent level.
            await prisma.task.update({
                where: { id: child.id },
                data: {
                    parentTaskId: parent.parentTaskId,
                },
            });

            const deletedParent = await prisma.task.update({
                where: { id: parent.id },
                data: {
                    deletedAt: new Date(),
                },
            });

            expect(deletedParent.deletedAt).not.toBeNull();

            const promotedChild = await prisma.task.findUniqueOrThrow({
                where: { id: child.id },
            });

            expect(promotedChild.parentTaskId).toBeNull();
        });

        it("rejects attaching a task to a soft-deleted project", async () => {
            const project = await createProject(workspaceId);

            await prisma.project.update({
                where: { id: project.id },
                data: {
                    deletedAt: new Date(),
                },
            });

            await expect(
                createTask(workspaceId, {
                    projectId: project.id,
                })
            ).rejects.toThrow();
        });

        it("rejects attaching a task to a soft-deleted parent", async () => {
            const parent = await createTask(workspaceId);

            await prisma.task.update({
                where: { id: parent.id },
                data: {
                    deletedAt: new Date(),
                },
            });

            await expect(
                createTask(workspaceId, {
                    parentTaskId: parent.id,
                })
            ).rejects.toThrow();
        });
    });

    describe("Database check constraints", () => {
        it("rejects COMPLETED tasks without completedAt", async () => {
            await expect(
                createTask(workspaceId, {
                    status: TaskStatus.COMPLETED,
                })
            ).rejects.toThrow();
        });

        it("rejects non-completed tasks with completedAt", async () => {
            await expect(
                createTask(workspaceId, {
                    status: TaskStatus.TODO,
                    completedAt: new Date(),
                })
            ).rejects.toThrow();
        });

        it("allows a completed task with completedAt", async () => {
            const completedAt = new Date();

            const task = await createTask(workspaceId, {
                status: TaskStatus.COMPLETED,
                completedAt,
            });

            expect(task.status).toBe(TaskStatus.COMPLETED);
            expect(task.completedAt).not.toBeNull();
        });

        it("rejects a project whose start date is after its due date", async () => {
            await expect(
                prisma.project.create({
                    data: {
                        workspaceId,
                        name: "Invalid Date Range Project",
                        startDate: new Date("2026-12-25T00:00:00.000Z"),
                        dueDate: new Date("2026-12-20T00:00:00.000Z"),
                    },
                })
            ).rejects.toThrow();
        });

        it("rejects a task with a negative position", async () => {
            await expect(
                createTask(workspaceId, {
                    position: -1,
                })
            ).rejects.toThrow();
        });
    });

    describe("Workspace immutability", () => {
        it("rejects moving a project to another workspace", async () => {
            const project = await createProject(workspaceId);

            await expect(
                prisma.project.update({
                    where: { id: project.id },
                    data: {
                        workspaceId: secondWorkspaceId,
                    },
                })
            ).rejects.toThrow();
        });

        it("rejects moving a task to another workspace", async () => {
            const task = await createTask(workspaceId);

            await expect(
                prisma.task.update({
                    where: { id: task.id },
                    data: {
                        workspaceId: secondWorkspaceId,
                    },
                })
            ).rejects.toThrow();
        });
    });
});
