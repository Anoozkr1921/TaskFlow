import { afterEach, describe, expect, it, jest } from "@jest/globals";

import { taskRepository } from "../../src/modules/tasks/task.repository.js";
import { taskService } from "../../src/modules/tasks/task.service.js";

import type { Task } from "../../src/generated/prisma/client.js";

const mockTask = {
    id: "task-1",
    workspaceId: "workspace-1",
    projectId: null,
    parentTaskId: null,
    title: "Complete assignment",
    description: null,
    status: "TODO",
    priority: "MEDIUM",
    dueDate: null,
    completedAt: null,
    deletedAt: null,
    position: 0,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
} as Task;

describe("Task Service Unit Tests", () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    describe("create()", () => {
        it("should create a task with normalized title and description", async () => {
            const createSpy = jest
                .spyOn(taskRepository, "create")
                .mockResolvedValue(mockTask);

            const result = await taskService.create("workspace-1", {
                title: "  Complete assignment  ",
                description: "  Finish the mathematics assignment  ",
            });

            expect(createSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    workspaceId: "workspace-1",
                    title: "Complete assignment",
                    description: "Finish the mathematics assignment",
                }),
            );

            expect(result).toBe(mockTask);
        });

        it("should normalize an empty description to null", async () => {
            const createSpy = jest
                .spyOn(taskRepository, "create")
                .mockResolvedValue(mockTask);

            await taskService.create("workspace-1", {
                title: "Complete assignment",
                description: "   ",
            });

            expect(createSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    description: null,
                }),
            );
        });

        it("should preserve a null description", async () => {
            const createSpy = jest
                .spyOn(taskRepository, "create")
                .mockResolvedValue(mockTask);

            await taskService.create("workspace-1", {
                title: "Complete assignment",
                description: null,
            });

            expect(createSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    description: null,
                }),
            );
        });

        it("should reject an empty title", async () => {
            const createSpy = jest.spyOn(taskRepository, "create");

            await expect(
                taskService.create("workspace-1", {
                    title: "   ",
                }),
            ).rejects.toThrow("Task title cannot be empty");

            expect(createSpy).not.toHaveBeenCalled();
        });

        it("should reject a title longer than 200 characters", async () => {
            const createSpy = jest.spyOn(taskRepository, "create");

            await expect(
                taskService.create("workspace-1", {
                    title: "a".repeat(201),
                }),
            ).rejects.toThrow(
                "Task title cannot exceed 200 characters",
            );

            expect(createSpy).not.toHaveBeenCalled();
        });

        it("should accept a title of exactly 200 characters", async () => {
            const createSpy = jest
                .spyOn(taskRepository, "create")
                .mockResolvedValue(mockTask);

            await taskService.create("workspace-1", {
                title: "a".repeat(200),
            });

            expect(createSpy).toHaveBeenCalledTimes(1);
        });

        it("should set completedAt when creating a completed task", async () => {
            const createSpy = jest
                .spyOn(taskRepository, "create")
                .mockResolvedValue(mockTask);

            const before = Date.now();

            await taskService.create("workspace-1", {
                title: "Completed task",
                status: "COMPLETED",
            });

            const after = Date.now();

            const call = createSpy.mock.calls[0]?.[0];

            expect(call?.status).toBe("COMPLETED");
            expect(call?.completedAt).toBeInstanceOf(Date);

            expect(call?.completedAt?.getTime()).toBeGreaterThanOrEqual(
                before,
            );

            expect(call?.completedAt?.getTime()).toBeLessThanOrEqual(
                after,
            );
        });

        it("should set completedAt to null for a non-completed task", async () => {
            const createSpy = jest
                .spyOn(taskRepository, "create")
                .mockResolvedValue(mockTask);

            await taskService.create("workspace-1", {
                title: "Pending task",
                status: "TODO",
            });

            expect(createSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    completedAt: null,
                }),
            );
        });

        it("should reject an invalid due date", async () => {
            const createSpy = jest.spyOn(taskRepository, "create");

            await expect(
                taskService.create("workspace-1", {
                    title: "Task",
                    dueDate: new Date("invalid"),
                }),
            ).rejects.toThrow("Invalid task due date");

            expect(createSpy).not.toHaveBeenCalled();
        });

        it("should reject a negative task position", async () => {
            const createSpy = jest.spyOn(taskRepository, "create");

            await expect(
                taskService.create("workspace-1", {
                    title: "Task",
                    position: -1,
                }),
            ).rejects.toThrow(
                "Task position must be a non-negative integer",
            );

            expect(createSpy).not.toHaveBeenCalled();
        });

        it("should reject a fractional task position", async () => {
            const createSpy = jest.spyOn(taskRepository, "create");

            await expect(
                taskService.create("workspace-1", {
                    title: "Task",
                    position: 1.5,
                }),
            ).rejects.toThrow(
                "Task position must be a non-negative integer",
            );

            expect(createSpy).not.toHaveBeenCalled();
        });
        it("should reject an unsafe task position", async () => {
            const createSpy = jest.spyOn(taskRepository, "create");

            await expect(
                taskService.create("workspace-1", {
                    title: "Task",
                    position: Number.MAX_SAFE_INTEGER + 1,
                }),
            ).rejects.toThrow(
                "Task position must be a non-negative integer",
            );

            expect(createSpy).not.toHaveBeenCalled();
        });

        it("should forward project, parent, due date and position", async () => {
            const createSpy = jest
                .spyOn(taskRepository, "create")
                .mockResolvedValue(mockTask);

            const dueDate = new Date("2026-12-31T00:00:00.000Z");

            await taskService.create("workspace-1", {
                title: "Child task",
                projectId: "project-1",
                parentTaskId: "parent-1",
                dueDate,
                position: 3,
            });

            expect(createSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    projectId: "project-1",
                    parentTaskId: "parent-1",
                    dueDate,
                    position: 3,
                }),
            );
        });
    });

    describe("getById()", () => {
        it("should return an active task", async () => {
            const findByIdSpy = jest
                .spyOn(taskRepository, "findById")
                .mockResolvedValue(mockTask);

            const result = await taskService.getById(
                "task-1",
                "workspace-1",
            );

            expect(findByIdSpy).toHaveBeenCalledWith(
                "task-1",
                "workspace-1",
            );

            expect(result).toBe(mockTask);
        });

        it("should throw 404 when the task does not exist", async () => {
            jest.spyOn(taskRepository, "findById")
                .mockResolvedValue(null);

            await expect(
                taskService.getById("missing-task", "workspace-1"),
            ).rejects.toThrow("Task not found");
        });
    });

    describe("list()", () => {
        it("should apply default pagination", async () => {
            const findManySpy = jest
                .spyOn(taskRepository, "findMany")
                .mockResolvedValue({
                    tasks: [mockTask],
                    total: 1,
                });

            const result = await taskService.list("workspace-1");

            expect(findManySpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    workspaceId: "workspace-1",
                    skip: 0,
                    take: 20,
                }),
            );

            expect(result.pagination).toEqual({
                page: 1,
                limit: 20,
                total: 1,
                totalPages: 1,
            });
        });

        it("should calculate pagination offset correctly", async () => {
            const findManySpy = jest
                .spyOn(taskRepository, "findMany")
                .mockResolvedValue({
                    tasks: [],
                    total: 45,
                });

            const result = await taskService.list("workspace-1", {
                page: 3,
                limit: 10,
            });

            expect(findManySpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    skip: 20,
                    take: 10,
                }),
            );

            expect(result.pagination).toEqual({
                page: 3,
                limit: 10,
                total: 45,
                totalPages: 5,
            });
        });

        it("should return zero total pages when no tasks exist", async () => {
            jest.spyOn(taskRepository, "findMany")
                .mockResolvedValue({
                    tasks: [],
                    total: 0,
                });

            const result = await taskService.list("workspace-1");

            expect(result.pagination.totalPages).toBe(0);
        });

        it("should forward all task filters", async () => {
            const findManySpy = jest
                .spyOn(taskRepository, "findMany")
                .mockResolvedValue({
                    tasks: [],
                    total: 0,
                });

            const dueDateFrom = new Date("2026-12-01T00:00:00.000Z");
            const dueDateTo = new Date("2026-12-31T00:00:00.000Z");

            await taskService.list("workspace-1", {
                status: "IN_PROGRESS",
                priority: "HIGH",
                projectId: "project-1",
                parentTaskId: "parent-1",
                dueDateFrom,
                dueDateTo,
            });

            expect(findManySpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    workspaceId: "workspace-1",
                    status: "IN_PROGRESS",
                    priority: "HIGH",
                    projectId: "project-1",
                    parentTaskId: "parent-1",
                    dueDateFrom,
                    dueDateTo,
                }),
            );
        });

        it("should allow null project and parent filters", async () => {
            const findManySpy = jest
                .spyOn(taskRepository, "findMany")
                .mockResolvedValue({
                    tasks: [],
                    total: 0,
                });

            await taskService.list("workspace-1", {
                projectId: null,
                parentTaskId: null,
            });

            expect(findManySpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    projectId: null,
                    parentTaskId: null,
                }),
            );
        });

        it("should reject an invalid page number", async () => {
            const findManySpy = jest.spyOn(taskRepository, "findMany");

            await expect(
                taskService.list("workspace-1", {
                    page: 0,
                }),
            ).rejects.toThrow("Page must be a positive integer");

            expect(findManySpy).not.toHaveBeenCalled();
        });

        it("should reject an invalid page limit", async () => {
            const findManySpy = jest.spyOn(taskRepository, "findMany");

            await expect(
                taskService.list("workspace-1", {
                    limit: 101,
                }),
            ).rejects.toThrow("Limit must be between 1 and 100");

            expect(findManySpy).not.toHaveBeenCalled();
        });

        it("should reject an unsafe pagination offset", async () => {
            const findManySpy = jest.spyOn(taskRepository, "findMany");

            await expect(
                taskService.list("workspace-1", {
                    page: Number.MAX_SAFE_INTEGER,
                    limit: 100,
                }),
            ).rejects.toThrow("Pagination offset is too large");

            expect(findManySpy).not.toHaveBeenCalled();
        });

        it("should reject an invalid due date range", async () => {
            const findManySpy = jest.spyOn(taskRepository, "findMany");

            await expect(
                taskService.list("workspace-1", {
                    dueDateFrom: new Date("2026-12-31T00:00:00.000Z"),
                    dueDateTo: new Date("2026-12-01T00:00:00.000Z"),
                }),
            ).rejects.toThrow(
                "Due date start cannot be after due date end",
            );

            expect(findManySpy).not.toHaveBeenCalled();
        });

        it("should reject an invalid date in the filter", async () => {
            const findManySpy = jest.spyOn(taskRepository, "findMany");

            await expect(
                taskService.list("workspace-1", {
                    dueDateFrom: new Date("invalid"),
                }),
            ).rejects.toThrow("Invalid task due date start");

            expect(findManySpy).not.toHaveBeenCalled();
        });
    });

    describe("update()", () => {
        it("should update and normalize the task title", async () => {
            const updateSpy = jest
                .spyOn(taskRepository, "update")
                .mockResolvedValue(mockTask);

            await taskService.update("task-1", "workspace-1", {
                title: "  Updated title  ",
            });

            expect(updateSpy).toHaveBeenCalledWith(
                "task-1",
                "workspace-1",
                {
                    title: "Updated title",
                },
            );
        });

        it("should reject an empty update", async () => {
            const updateSpy = jest.spyOn(taskRepository, "update");

            await expect(
                taskService.update("task-1", "workspace-1", {}),
            ).rejects.toThrow(
                "At least one task field must be provided",
            );

            expect(updateSpy).not.toHaveBeenCalled();
        });

        it("should set completedAt when marking a task completed", async () => {
            const updateSpy = jest
                .spyOn(taskRepository, "update")
                .mockResolvedValue(mockTask);

            const before = Date.now();

            await taskService.update("task-1", "workspace-1", {
                status: "COMPLETED",
            });

            const after = Date.now();
            const data = updateSpy.mock.calls[0]?.[2];

            expect(data?.status).toBe("COMPLETED");
            expect(data?.completedAt).toBeInstanceOf(Date);

            expect(data?.completedAt?.getTime()).toBeGreaterThanOrEqual(
                before,
            );

            expect(data?.completedAt?.getTime()).toBeLessThanOrEqual(
                after,
            );
        });

        it("should clear completedAt when reopening a task", async () => {
            const updateSpy = jest
                .spyOn(taskRepository, "update")
                .mockResolvedValue(mockTask);

            await taskService.update("task-1", "workspace-1", {
                status: "IN_PROGRESS",
            });

            expect(updateSpy).toHaveBeenCalledWith(
                "task-1",
                "workspace-1",
                {
                    status: "IN_PROGRESS",
                    completedAt: null,
                },
            );
        });

        it("should not modify completedAt during unrelated updates", async () => {
            const updateSpy = jest
                .spyOn(taskRepository, "update")
                .mockResolvedValue(mockTask);

            await taskService.update("task-1", "workspace-1", {
                priority: "HIGH",
            });

            expect(updateSpy).toHaveBeenCalledWith(
                "task-1",
                "workspace-1",
                {
                    priority: "HIGH",
                },
            );
        });

        it("should normalize an empty description to null", async () => {
            const updateSpy = jest
                .spyOn(taskRepository, "update")
                .mockResolvedValue(mockTask);

            await taskService.update("task-1", "workspace-1", {
                description: "   ",
            });

            expect(updateSpy).toHaveBeenCalledWith(
                "task-1",
                "workspace-1",
                {
                    description: null,
                },
            );
        });

        it("should allow clearing nullable fields", async () => {
            const updateSpy = jest
                .spyOn(taskRepository, "update")
                .mockResolvedValue(mockTask);

            await taskService.update("task-1", "workspace-1", {
                description: null,
                projectId: null,
                parentTaskId: null,
                dueDate: null,
            });

            expect(updateSpy).toHaveBeenCalledWith(
                "task-1",
                "workspace-1",
                {
                    description: null,
                    projectId: null,
                    parentTaskId: null,
                    dueDate: null,
                },
            );
        });

        it("should reject an invalid due date", async () => {
            const updateSpy = jest.spyOn(taskRepository, "update");

            await expect(
                taskService.update("task-1", "workspace-1", {
                    dueDate: new Date("invalid"),
                }),
            ).rejects.toThrow("Invalid task due date");

            expect(updateSpy).not.toHaveBeenCalled();
        });

        it("should reject an invalid position", async () => {
            const updateSpy = jest.spyOn(taskRepository, "update");

            await expect(
                taskService.update("task-1", "workspace-1", {
                    position: -5,
                }),
            ).rejects.toThrow(
                "Task position must be a non-negative integer",
            );

            expect(updateSpy).not.toHaveBeenCalled();
        });

        it("should throw 404 when the task does not exist", async () => {
            jest.spyOn(taskRepository, "update")
                .mockResolvedValue(null);

            await expect(
                taskService.update("missing-task", "workspace-1", {
                    title: "Updated title",
                }),
            ).rejects.toThrow("Task not found");
        });
    });

    describe("delete()", () => {
        it("should soft-delete a task", async () => {
            const softDeleteSpy = jest
                .spyOn(taskRepository, "softDelete")
                .mockResolvedValue(mockTask);

            const result = await taskService.delete(
                "task-1",
                "workspace-1",
            );

            expect(softDeleteSpy).toHaveBeenCalledWith(
                "task-1",
                "workspace-1",
            );

            expect(result).toBe(mockTask);
        });

        it("should throw 404 when the task does not exist", async () => {
            jest.spyOn(taskRepository, "softDelete")
                .mockResolvedValue(null);

            await expect(
                taskService.delete("missing-task", "workspace-1"),
            ).rejects.toThrow("Task not found");
        });
    });
});