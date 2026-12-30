
import {
    afterAll,
    beforeAll,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";

import { prisma } from "../../src/config/database.js";
import { projectRepository } from "../../src/modules/projects/project.repository.js";
import {
    ProjectStatus,
} from "../../src/generated/prisma/enums.js";
import {
    cleanupTestDatabase,
    createTestEmail,
} from "../helpers/test-db.js";

jest.setTimeout(30_000);

const TEST_PREFIX = "integration-project-repository-";

describe("Project repository integration", () => {
    let workspaceId: string;
    let secondWorkspaceId: string;

    beforeAll(async () => {
        await cleanupTestDatabase(TEST_PREFIX);

        const firstUser = await prisma.user.create({
            data: {
                name: "Project Repository User",
                email: createTestEmail(TEST_PREFIX),
                passwordHash: "integration-test-password-hash",
            },
        });

        const secondUser = await prisma.user.create({
            data: {
                name: "Project Repository User Two",
                email: createTestEmail(TEST_PREFIX),
                passwordHash: "integration-test-password-hash",
            },
        });

        const firstWorkspace = await prisma.workspace.create({
            data: {
                ownerId: firstUser.id,
                name: "Project Repository Workspace",
            },
        });

        const secondWorkspace = await prisma.workspace.create({
            data: {
                ownerId: secondUser.id,
                name: "Project Repository Workspace Two",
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
        it("creates a project inside the specified workspace", async () => {
            const project = await projectRepository.create({
                workspaceId,
                name: "Repository Created Project",
            });

            expect(project.workspaceId).toBe(workspaceId);
            expect(project.name).toBe("Repository Created Project");
            expect(project.status).toBe(ProjectStatus.ACTIVE);
            expect(project.deletedAt).toBeNull();
        });

        it("creates a project with optional fields", async () => {
            const startDate = new Date("2026-12-20T00:00:00.000Z");
            const dueDate = new Date("2026-12-30T00:00:00.000Z");

            const project = await projectRepository.create({
                workspaceId,
                name: "Project With Optional Fields",
                description: "Repository integration test",
                status: ProjectStatus.COMPLETED,
                startDate,
                dueDate,
            });

            expect(project.description).toBe(
                "Repository integration test",
            );
            expect(project.status).toBe(ProjectStatus.COMPLETED);
            expect(project.startDate).toEqual(startDate);
            expect(project.dueDate).toEqual(dueDate);
        });
    });

    describe("findById", () => {
        it("finds an active project in its workspace", async () => {
            const created = await projectRepository.create({
                workspaceId,
                name: "Find Project Test",
            });

            const found = await projectRepository.findById(
                created.id,
                workspaceId,
            );

            expect(found).not.toBeNull();
            expect(found?.id).toBe(created.id);
        });

        it("returns null for a project belonging to another workspace", async () => {
            const foreignProject = await projectRepository.create({
                workspaceId: secondWorkspaceId,
                name: "Foreign Project",
            });

            const found = await projectRepository.findById(
                foreignProject.id,
                workspaceId,
            );

            expect(found).toBeNull();
        });

        it("returns null for a soft-deleted project", async () => {
            const project = await projectRepository.create({
                workspaceId,
                name: "Deleted Project",
            });

            await prisma.project.update({
                where: { id: project.id },
                data: { deletedAt: new Date() },
            });

            const found = await projectRepository.findById(
                project.id,
                workspaceId,
            );

            expect(found).toBeNull();
        });
    });

    describe("findMany", () => {
        it("returns only active projects from the specified workspace", async () => {
            const first = await projectRepository.create({
                workspaceId,
                name: "List Project One",
            });

            const second = await projectRepository.create({
                workspaceId,
                name: "List Project Two",
            });

            await projectRepository.create({
                workspaceId: secondWorkspaceId,
                name: "Foreign List Project",
            });

            const result = await projectRepository.findMany({
                workspaceId,
                skip: 0,
                take: 100,
            });

            const returnedIds = result.projects.map(
                (project) => project.id,
            );

            expect(returnedIds).toContain(first.id);
            expect(returnedIds).toContain(second.id);

            expect(
                result.projects.every(
                    (project) =>
                        project.workspaceId === workspaceId &&
                        project.deletedAt === null,
                ),
            ).toBe(true);
        });

        it("applies pagination correctly", async () => {
            await Promise.all(
                Array.from({ length: 3 }, (_, index) =>
                    projectRepository.create({
                        workspaceId,
                        name: `Pagination Project ${index}`,
                    }),
                ),
            );

            const allProjects = await projectRepository.findMany({
                workspaceId,
                skip: 0,
                take: 100,
            });

            const secondProject = await projectRepository.findMany({
                workspaceId,
                skip: 1,
                take: 1,
            });

            expect(secondProject.projects).toHaveLength(1);
            expect(secondProject.total).toBe(allProjects.total);
            expect(secondProject.projects[0].id).toBe(
                allProjects.projects[1].id,
            );
        });
        it("filters projects by status", async () => {
            const activeProject = await projectRepository.create({
                workspaceId,
                name: "Active Filter Project",
                status: ProjectStatus.ACTIVE,
            });

            await projectRepository.create({
                workspaceId,
                name: "Archived Filter Project",
                status: ProjectStatus.ARCHIVED,
            });

            const result = await projectRepository.findMany({
                workspaceId,
                status: ProjectStatus.ACTIVE,
                skip: 0,
                take: 100,
            });

            expect(
                result.projects.every(
                    (project) =>
                        project.status === ProjectStatus.ACTIVE,
                ),
            ).toBe(true);

            expect(
                result.projects.some(
                    (project) => project.id === activeProject.id,
                ),
            ).toBe(true);
        });
    });

    describe("update", () => {
        it("updates an active project", async () => {
            const project = await projectRepository.create({
                workspaceId,
                name: "Original Project Name",
            });

            const updated = await projectRepository.update(
                project.id,
                workspaceId,
                {
                    name: "Updated Project Name",
                    description: "Updated description",
                },
            );

            expect(updated).not.toBeNull();
            expect(updated?.name).toBe("Updated Project Name");
            expect(updated?.description).toBe("Updated description");
        });

        it("returns null when the project belongs to another workspace", async () => {
            const project = await projectRepository.create({
                workspaceId: secondWorkspaceId,
                name: "Foreign Update Project",
            });

            const updated = await projectRepository.update(
                project.id,
                workspaceId,
                {
                    name: "Unauthorized Update",
                },
            );

            expect(updated).toBeNull();

            const unchanged = await prisma.project.findUniqueOrThrow({
                where: { id: project.id },
            });

            expect(unchanged.name).toBe("Foreign Update Project");
        });

        it("returns null when updating a soft-deleted project", async () => {
            const project = await projectRepository.create({
                workspaceId,
                name: "Deleted Update Project",
            });

            await prisma.project.update({
                where: { id: project.id },
                data: { deletedAt: new Date() },
            });

            const updated = await projectRepository.update(
                project.id,
                workspaceId,
                {
                    name: "Should Not Update",
                },
            );

            expect(updated).toBeNull();
        });
    });

    describe("softDelete", () => {
        it("soft-deletes a project", async () => {
            const project = await projectRepository.create({
                workspaceId,
                name: "Project To Delete",
            });

            const deleted = await projectRepository.softDelete(
                project.id,
                workspaceId,
            );

            expect(deleted).not.toBeNull();
            expect(deleted?.deletedAt).not.toBeNull();

            const activeProject = await projectRepository.findById(
                project.id,
                workspaceId,
            );

            expect(activeProject).toBeNull();
        });

        it("detaches tasks and preserves their hierarchy", async () => {
            const project = await projectRepository.create({
                workspaceId,
                name: "Project With Task Hierarchy",
            });

            const parent = await prisma.task.create({
                data: {
                    workspaceId,
                    projectId: project.id,
                    title: "Parent Task",
                },
            });

            const child = await prisma.task.create({
                data: {
                    workspaceId,
                    projectId: project.id,
                    parentTaskId: parent.id,
                    title: "Child Task",
                },
            });

            const deleted = await projectRepository.softDelete(
                project.id,
                workspaceId,
            );

            expect(deleted?.deletedAt).not.toBeNull();

            const preservedParent =
                await prisma.task.findUniqueOrThrow({
                    where: { id: parent.id },
                });

            const preservedChild =
                await prisma.task.findUniqueOrThrow({
                    where: { id: child.id },
                });

            expect(preservedParent.projectId).toBeNull();
            expect(preservedChild.projectId).toBeNull();

            // Parent-child hierarchy must remain unchanged.
            expect(preservedParent.deletedAt).toBeNull();
            expect(preservedChild.deletedAt).toBeNull();
            expect(preservedChild.parentTaskId).toBe(parent.id);
        });

        it("also detaches soft-deleted tasks", async () => {
            const project = await projectRepository.create({
                workspaceId,
                name: "Project With Deleted Task",
            });

            const task = await prisma.task.create({
                data: {
                    workspaceId,
                    projectId: project.id,
                    title: "Task To Soft Delete",
                },
            });

            await prisma.task.update({
                where: { id: task.id },
                data: {
                    deletedAt: new Date(),
                },
            });

            const deleted = await projectRepository.softDelete(
                project.id,
                workspaceId,
            );

            expect(deleted?.deletedAt).not.toBeNull();

            const preservedTask =
                await prisma.task.findUniqueOrThrow({
                    where: { id: task.id },
                });

            expect(preservedTask.projectId).toBeNull();
            expect(preservedTask.deletedAt).not.toBeNull();
        });

        it("returns null for a project in another workspace", async () => {
            const project = await projectRepository.create({
                workspaceId: secondWorkspaceId,
                name: "Foreign Delete Project",
            });

            const deleted = await projectRepository.softDelete(
                project.id,
                workspaceId,
            );

            expect(deleted).toBeNull();

            const unchanged = await prisma.project.findUniqueOrThrow({
                where: { id: project.id },
            });

            expect(unchanged.deletedAt).toBeNull();
        });

        it("returns null when the project is already deleted", async () => {
            const project = await projectRepository.create({
                workspaceId,
                name: "Already Deleted Project",
            });

            await prisma.project.update({
                where: { id: project.id },
                data: { deletedAt: new Date() },
            });

            const deleted = await projectRepository.softDelete(
                project.id,
                workspaceId,
            );

            expect(deleted).toBeNull();
        });
    });
});
