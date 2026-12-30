import {
    afterAll,
    beforeAll,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";

import { prisma } from "../../src/config/database.js";
import { taskRepository } from "../../src/modules/tasks/task.repository.js";
import {
    TaskPriority,
    TaskStatus,
} from "../../src/generated/prisma/enums.js";
import {
    cleanupTestDatabase,
    createTestEmail,
} from "../helpers/test-db.js";

jest.setTimeout(90_000);

const TEST_PREFIX = "integration-task-repository-";

describe("Task repository integration", () => {
    let workspaceId: string;
    let secondWorkspaceId: string;

    beforeAll(async () => {
        await cleanupTestDatabase(TEST_PREFIX);

        const firstUser = await prisma.user.create({
            data: {
                name: "Task Repository User",
                email: createTestEmail(TEST_PREFIX),
                passwordHash: "integration-test-password-hash",
            },
        });

        const secondUser = await prisma.user.create({
            data: {
                name: "Task Repository User Two",
                email: createTestEmail(TEST_PREFIX),
                passwordHash: "integration-test-password-hash",
            },
        });

        const firstWorkspace = await prisma.workspace.create({
            data: {
                ownerId: firstUser.id,
                name: "Task Repository Workspace",
            },
        });

        const secondWorkspace = await prisma.workspace.create({
            data: {
                ownerId: secondUser.id,
                name: "Task Repository Workspace Two",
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

    describe("create", () => {
        it("creates a task with default values", async () => {
            const task = await taskRepository.create({
                workspaceId,
                title: "Repository Created Task",
            });

            expect(task.workspaceId).toBe(workspaceId);
            expect(task.title).toBe("Repository Created Task");
            expect(task.status).toBe(TaskStatus.TODO);
            expect(task.priority).toBe(TaskPriority.MEDIUM);
            expect(task.projectId).toBeNull();
            expect(task.parentTaskId).toBeNull();
            expect(task.deletedAt).toBeNull();
            expect(task.completedAt).toBeNull();
            expect(task.position).toBe(0);
        });

        it("creates a task with optional fields", async () => {
            const project = await prisma.project.create({
                data: {
                    workspaceId,
                    name: "Task Repository Project",
                },
            });

            const dueDate = new Date("2026-12-30T00:00:00.000Z");

            const task = await taskRepository.create({
                workspaceId,
                title: "Task With Optional Fields",
                description: "Repository integration test",
                status: TaskStatus.IN_PROGRESS,
                priority: TaskPriority.HIGH,
                projectId: project.id,
                dueDate,
                position: 5,
            });

            expect(task.description).toBe("Repository integration test");
            expect(task.status).toBe(TaskStatus.IN_PROGRESS);
            expect(task.priority).toBe(TaskPriority.HIGH);
            expect(task.projectId).toBe(project.id);
            expect(task.dueDate).toEqual(dueDate);
            expect(task.position).toBe(5);
        });

        it("creates a child task under an existing parent", async () => {
            const parent = await taskRepository.create({
                workspaceId,
                title: "Parent Task",
            });

            const child = await taskRepository.create({
                workspaceId,
                title: "Child Task",
                parentTaskId: parent.id,
            });

            expect(child.parentTaskId).toBe(parent.id);
        });

        it("rejects a parent belonging to another workspace", async () => {
            const foreignParent = await taskRepository.create({
                workspaceId: secondWorkspaceId,
                title: "Foreign Parent Task",
            });

            await expect(
                taskRepository.create({
                    workspaceId,
                    title: "Invalid Child Task",
                    parentTaskId: foreignParent.id,
                }),
            ).rejects.toThrow();
        });
    });

    describe("findById", () => {
        it("finds an active task in its workspace", async () => {
            const created = await taskRepository.create({
                workspaceId,
                title: "Find Task Test",
            });

            const found = await taskRepository.findById(
                created.id,
                workspaceId,
            );

            expect(found).not.toBeNull();
            expect(found?.id).toBe(created.id);
        });

        it("returns null for a task belonging to another workspace", async () => {
            const foreignTask = await taskRepository.create({
                workspaceId: secondWorkspaceId,
                title: "Foreign Task",
            });

            const found = await taskRepository.findById(
                foreignTask.id,
                workspaceId,
            );

            expect(found).toBeNull();
        });

        it("returns null for a soft-deleted task", async () => {
            const task = await taskRepository.create({
                workspaceId,
                title: "Deleted Task",
            });

            await prisma.task.update({
                where: { id: task.id },
                data: { deletedAt: new Date() },
            });

            const found = await taskRepository.findById(
                task.id,
                workspaceId,
            );

            expect(found).toBeNull();
        });
    });

    describe("findMany", () => {
        it("returns only active tasks from the specified workspace", async () => {
            const first = await taskRepository.create({
                workspaceId,
                title: "List Task One",
            });

            const second = await taskRepository.create({
                workspaceId,
                title: "List Task Two",
            });

            await taskRepository.create({
                workspaceId: secondWorkspaceId,
                title: "Foreign List Task",
            });

            const result = await taskRepository.findMany({
                workspaceId,
                skip: 0,
                take: 100,
            });

            const returnedIds = result.tasks.map((task) => task.id);

            expect(returnedIds).toContain(first.id);
            expect(returnedIds).toContain(second.id);

            expect(
                result.tasks.every(
                    (task) =>
                        task.workspaceId === workspaceId &&
                        task.deletedAt === null,
                ),
            ).toBe(true);
        });

        it("applies pagination correctly", async () => {
            await Promise.all(
                Array.from({ length: 3 }, (_, index) =>
                    taskRepository.create({
                        workspaceId,
                        title: `Pagination Task ${index}`,
                    }),
                ),
            );

            const allTasks = await taskRepository.findMany({
                workspaceId,
                skip: 0,
                take: 100,
            });

            const secondTask = await taskRepository.findMany({
                workspaceId,
                skip: 1,
                take: 1,
            });

            expect(secondTask.tasks).toHaveLength(1);
            expect(secondTask.total).toBe(allTasks.total);

            expect(secondTask.tasks[0]?.id).toBe(
                allTasks.tasks[1]?.id,
            );
        });

        it("filters tasks by status and priority", async () => {
            const matchingTask = await taskRepository.create({
                workspaceId,
                title: "Matching Filter Task",
                status: TaskStatus.IN_PROGRESS,
                priority: TaskPriority.URGENT,
            });

            await taskRepository.create({
                workspaceId,
                title: "Non Matching Filter Task",
                status: TaskStatus.TODO,
                priority: TaskPriority.LOW,
            });

            const result = await taskRepository.findMany({
                workspaceId,
                status: TaskStatus.IN_PROGRESS,
                priority: TaskPriority.URGENT,
                skip: 0,
                take: 100,
            });

            expect(
                result.tasks.some(
                    (task) => task.id === matchingTask.id,
                ),
            ).toBe(true);

            expect(
                result.tasks.every(
                    (task) =>
                        task.status === TaskStatus.IN_PROGRESS &&
                        task.priority === TaskPriority.URGENT,
                ),
            ).toBe(true);
        });

        it("filters tasks by project and parent", async () => {
            const project = await prisma.project.create({
                data: {
                    workspaceId,
                    name: "Task Filter Project",
                },
            });

            const parent = await taskRepository.create({
                workspaceId,
                title: "Filter Parent",
                projectId: project.id,
            });

            const child = await taskRepository.create({
                workspaceId,
                title: "Filter Child",
                projectId: project.id,
                parentTaskId: parent.id,
            });

            const result = await taskRepository.findMany({
                workspaceId,
                projectId: project.id,
                parentTaskId: parent.id,
                skip: 0,
                take: 100,
            });

            expect(result.tasks.map((task) => task.id)).toContain(child.id);
            expect(
                result.tasks.every(
                    (task) =>
                        task.projectId === project.id &&
                        task.parentTaskId === parent.id,
                ),
            ).toBe(true);
        });

        it("filters tasks by due-date range", async () => {
            const first = await taskRepository.create({
                workspaceId,
                title: "Due Date Range Task One",
                dueDate: new Date("2026-12-20T00:00:00.000Z"),
            });

            const second = await taskRepository.create({
                workspaceId,
                title: "Due Date Range Task Two",
                dueDate: new Date("2026-12-30T00:00:00.000Z"),
            });

            const result = await taskRepository.findMany({
                workspaceId,
                dueDateFrom: new Date("2026-12-19T00:00:00.000Z"),
                dueDateTo: new Date("2026-12-21T00:00:00.000Z"),
                skip: 0,
                take: 100,
            });

            const returnedIds = result.tasks.map((task) => task.id);

            expect(returnedIds).toContain(first.id);
            expect(returnedIds).not.toContain(second.id);
        });
    });

    describe("update", () => {
        it("updates ordinary task fields", async () => {
            const task = await taskRepository.create({
                workspaceId,
                title: "Original Task Name",
            });

            const updated = await taskRepository.update(
                task.id,
                workspaceId,
                {
                    title: "Updated Task Name",
                    description: "Updated description",
                    priority: TaskPriority.HIGH,
                },
            );

            expect(updated).not.toBeNull();
            expect(updated?.title).toBe("Updated Task Name");
            expect(updated?.description).toBe("Updated description");
            expect(updated?.priority).toBe(TaskPriority.HIGH);
        });

        it("updates a task parent safely", async () => {
            const firstParent = await taskRepository.create({
                workspaceId,
                title: "First Parent",
            });

            const secondParent = await taskRepository.create({
                workspaceId,
                title: "Second Parent",
            });

            const child = await taskRepository.create({
                workspaceId,
                title: "Reparented Child",
                parentTaskId: firstParent.id,
            });

            const updated = await taskRepository.update(
                child.id,
                workspaceId,
                {
                    parentTaskId: secondParent.id,
                },
            );

            expect(updated?.parentTaskId).toBe(secondParent.id);
        });

        it("clears nullable fields when null is provided", async () => {
            const project = await prisma.project.create({
                data: {
                    workspaceId,
                    name: "Nullable Field Project",
                },
            });

            const task = await taskRepository.create({
                workspaceId,
                title: "Nullable Field Task",
                description: "Original description",
                projectId: project.id,
            });

            const updated = await taskRepository.update(
                task.id,
                workspaceId,
                {
                    description: null,
                    projectId: null,
                },
            );

            expect(updated?.description).toBeNull();
            expect(updated?.projectId).toBeNull();
        });

        it("returns null for a task belonging to another workspace", async () => {
            const task = await taskRepository.create({
                workspaceId: secondWorkspaceId,
                title: "Foreign Update Task",
            });

            const updated = await taskRepository.update(
                task.id,
                workspaceId,
                {
                    title: "Unauthorized Update",
                },
            );

            expect(updated).toBeNull();
        });

        it("returns null when updating a soft-deleted task", async () => {
            const task = await taskRepository.create({
                workspaceId,
                title: "Deleted Update Task",
            });

            await prisma.task.update({
                where: { id: task.id },
                data: { deletedAt: new Date() },
            });

            const updated = await taskRepository.update(
                task.id,
                workspaceId,
                {
                    title: "Should Not Update",
                },
            );

            expect(updated).toBeNull();
        });
    });

    describe("softDelete", () => {
        it("soft-deletes a task without children", async () => {
            const task = await taskRepository.create({
                workspaceId,
                title: "Task To Delete",
            });

            const deleted = await taskRepository.softDelete(
                task.id,
                workspaceId,
            );

            expect(deleted).not.toBeNull();
            expect(deleted?.deletedAt).not.toBeNull();

            const activeTask = await taskRepository.findById(
                task.id,
                workspaceId,
            );

            expect(activeTask).toBeNull();
        });

        it("promotes direct children to the deleted task's parent", async () => {
            const parent = await taskRepository.create({
                workspaceId,
                title: "Grandparent Task",
            });

            const task = await taskRepository.create({
                workspaceId,
                title: "Task To Delete",
                parentTaskId: parent.id,
            });

            const firstChild = await taskRepository.create({
                workspaceId,
                title: "First Child",
                parentTaskId: task.id,
            });

            const secondChild = await taskRepository.create({
                workspaceId,
                title: "Second Child",
                parentTaskId: task.id,
            });

            const deleted = await taskRepository.softDelete(
                task.id,
                workspaceId,
            );

            expect(deleted?.deletedAt).not.toBeNull();

            const preservedFirstChild =
                await prisma.task.findUniqueOrThrow({
                    where: { id: firstChild.id },
                });

            const preservedSecondChild =
                await prisma.task.findUniqueOrThrow({
                    where: { id: secondChild.id },
                });

            expect(preservedFirstChild.parentTaskId).toBe(parent.id);
            expect(preservedSecondChild.parentTaskId).toBe(parent.id);
        });

        it("preserves deeper descendants during promotion", async () => {
            const task = await taskRepository.create({
                workspaceId,
                title: "Task To Delete With Descendants",
            });

            const child = await taskRepository.create({
                workspaceId,
                title: "Direct Child",
                parentTaskId: task.id,
            });

            const grandchild = await taskRepository.create({
                workspaceId,
                title: "Grandchild",
                parentTaskId: child.id,
            });

            await taskRepository.softDelete(task.id, workspaceId);

            const preservedGrandchild =
                await prisma.task.findUniqueOrThrow({
                    where: { id: grandchild.id },
                });

            expect(preservedGrandchild.parentTaskId).toBe(child.id);
        });

        it("preserves children when deleting a root task", async () => {
            const task = await taskRepository.create({
                workspaceId,
                title: "Root Task To Delete",
            });

            const child = await taskRepository.create({
                workspaceId,
                title: "Root Child",
                parentTaskId: task.id,
            });

            await taskRepository.softDelete(task.id, workspaceId);

            const preservedChild =
                await prisma.task.findUniqueOrThrow({
                    where: { id: child.id },
                });

            expect(preservedChild.parentTaskId).toBeNull();
        });

        it("returns null for a task in another workspace", async () => {
            const task = await taskRepository.create({
                workspaceId: secondWorkspaceId,
                title: "Foreign Delete Task",
            });

            const deleted = await taskRepository.softDelete(
                task.id,
                workspaceId,
            );

            expect(deleted).toBeNull();

            const unchanged = await prisma.task.findUniqueOrThrow({
                where: { id: task.id },
            });

            expect(unchanged.deletedAt).toBeNull();
        });

        it("returns null when the task is already deleted", async () => {
            const task = await taskRepository.create({
                workspaceId,
                title: "Already Deleted Task",
            });

            await prisma.task.update({
                where: { id: task.id },
                data: { deletedAt: new Date() },
            });

            const deleted = await taskRepository.softDelete(
                task.id,
                workspaceId,
            );

            expect(deleted).toBeNull();
        });
    });
});