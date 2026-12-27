
import { randomUUID } from "node:crypto";
import {
    afterAll,
    beforeAll,
    describe,
    expect,
    it,
    jest,
} from "@jest/globals";
import request from "supertest";

import app from "../../src/app.js";
import { prisma } from "../../src/config/database.js";
import redis from "../../src/config/redis.js";
import { tokenService } from "../../src/modules/auth/token.service.js";
import {
    cleanupTestDatabase,
    createTestEmail,
} from "../helpers/test-db.js";

const PROJECT_API_TEST_PREFIX = "integration-project-api-";

jest.setTimeout(90_000);

describe("Project API Integration Tests", () => {
    let ownerId: string;
    let ownerAccessToken: string;
    let otherUserAccessToken: string;

    beforeAll(async () => {
        if (process.env.NODE_ENV !== "test") {
            throw new Error("Integration tests must use NODE_ENV=test");
        }

        await prisma.$connect();
        await cleanupTestDatabase(PROJECT_API_TEST_PREFIX);

        const owner = await prisma.user.create({
            data: {
                name: "Project API Owner",
                email: createTestEmail(PROJECT_API_TEST_PREFIX),
                passwordHash: "integration-test-password-hash",
            },
        });

        const otherUser = await prisma.user.create({
            data: {
                name: "Project API Other User",
                email: createTestEmail(PROJECT_API_TEST_PREFIX),
                passwordHash: "integration-test-password-hash",
            },
        });

        await prisma.workspace.createMany({
            data: [
                {
                    ownerId: owner.id,
                    name: "Personal",
                },
                {
                    ownerId: otherUser.id,
                    name: "Personal",
                },
            ],
        });

        ownerId = owner.id;

        ownerAccessToken = tokenService.generateAccessToken(
            owner.id,
            owner.role,
            owner.tokenVersion,
        );

        otherUserAccessToken = tokenService.generateAccessToken(
            otherUser.id,
            otherUser.role,
            otherUser.tokenVersion,
        );
    }, 30_000);

    afterAll(async () => {
        try {
            await cleanupTestDatabase(PROJECT_API_TEST_PREFIX);
        } finally {
            try {
                await prisma.$disconnect();
            } finally {
                await redis.quit();
            }
        }
    }, 30_000);

    const createProject = async (
        name: string,
        token = ownerAccessToken,
    ): Promise<{ id: string }> => {
        const response = await request(app)
            .post("/api/v1/projects")
            .set("Authorization", `Bearer ${token}`)
            .send({ name });

        if (response.status !== 201) {
            throw new Error(
                `Project creation failed: HTTP ${response.status}\n` +
                JSON.stringify(response.body, null, 2),
            );
        }

        return response.body.data as { id: string };
    };

    describe("Authentication and validation", () => {
        it("should reject unauthenticated project creation", async () => {
            const response = await request(app)
                .post("/api/v1/projects")
                .send({ name: "Unauthorized Project" });

            expect(response.status).toBe(401);
            expect(response.body.success).toBe(false);
        });

        it("should reject unauthenticated project listing", async () => {
            const response = await request(app)
                .get("/api/v1/projects");

            expect(response.status).toBe(401);
        });

        it("should reject an invalid project ID", async () => {
            const response = await request(app)
                .get("/api/v1/projects/not-a-valid-uuid")
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(400);
            expect(response.body.success).toBe(false);
        });

        it("should reject project creation without a name", async () => {
            const response = await request(app)
                .post("/api/v1/projects")
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({ description: "Missing project name" });

            expect(response.status).toBe(400);
            expect(response.body.success).toBe(false);
        });

        it("should reject an empty project name", async () => {
            const response = await request(app)
                .post("/api/v1/projects")
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({ name: "   " });

            expect(response.status).toBe(400);
        });

        it("should reject unknown project fields", async () => {
            const response = await request(app)
                .post("/api/v1/projects")
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    name: "Invalid Project",
                    workspaceId: randomUUID(),
                });

            expect(response.status).toBe(400);
        });

        it("should reject an impossible calendar date", async () => {
            const response = await request(app)
                .post("/api/v1/projects")
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    name: "Invalid Date Project",
                    startDate: "2026-02-30",
                });

            expect(response.status).toBe(400);
        });

        it("should reject invalid pagination parameters", async () => {
            const response = await request(app)
                .get("/api/v1/projects?page=0")
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(400);
        });

        it("should reject a limit greater than 100", async () => {
            const response = await request(app)
                .get("/api/v1/projects?limit=101")
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(400);
        });
    });

    describe("POST /api/v1/projects", () => {
        it("should create a project in the authenticated user's workspace", async () => {
            const response = await request(app)
                .post("/api/v1/projects")
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    name: "API Created Project",
                });

            expect(response.status).toBe(201);

            expect(response.body).toMatchObject({
                success: true,
                message: "Project created successfully",
                data: {
                    name: "API Created Project",
                    status: "ACTIVE",
                    deletedAt: null,
                },
            });

            const project = await prisma.project.findUniqueOrThrow({
                where: {
                    id: response.body.data.id,
                },
            });

            expect(project.workspaceId).toBeDefined();
            expect(project.workspaceId).not.toBe("");
            expect(project.name).toBe("API Created Project");
        });

        it("should trim project names and descriptions", async () => {
            const response = await request(app)
                .post("/api/v1/projects")
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    name: "  Trimmed Project  ",
                    description: "  Project description  ",
                });

            expect(response.status).toBe(201);
            expect(response.body.data.name).toBe("Trimmed Project");
            expect(response.body.data.description).toBe(
                "Project description",
            );
        });

        it("should create a project with optional fields", async () => {
            const response = await request(app)
                .post("/api/v1/projects")
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    name: "Project With Dates",
                    description: "Date validation test",
                    status: "COMPLETED",
                    startDate: "2026-12-20",
                    dueDate: "2026-12-30",
                });

            expect(response.status).toBe(201);

            expect(response.body.data).toMatchObject({
                name: "Project With Dates",
                description: "Date validation test",
                status: "COMPLETED",
            });

            expect(response.body.data.startDate).toContain("2026-12-20");
            expect(response.body.data.dueDate).toContain("2026-12-30");
        });

        it("should accept a valid leap-day date", async () => {
            const response = await request(app)
                .post("/api/v1/projects")
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    name: "Leap Year Project",
                    startDate: "2028-02-29",
                    dueDate: "2028-03-01",
                });

            expect(response.status).toBe(201);
        });

        it("should reject a start date after the due date", async () => {
            const response = await request(app)
                .post("/api/v1/projects")
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    name: "Invalid Date Range",
                    startDate: "2026-12-30",
                    dueDate: "2026-12-20",
                });

            expect(response.status).toBe(400);
        });
    });

    describe("GET /api/v1/projects", () => {
        it("should list only projects belonging to the authenticated workspace", async () => {
            const ownProject = await createProject("Owner Project");
            const foreignProject = await createProject(
                "Other User Project",
                otherUserAccessToken,
            );

            const response = await request(app)
                .get("/api/v1/projects")
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(200);
            expect(response.body.success).toBe(true);

            const returnedIds = response.body.data.projects.map(
                (project: { id: string }) => project.id,
            );

            expect(returnedIds).toContain(ownProject.id);
            expect(returnedIds).not.toContain(foreignProject.id);
        });

        it("should return pagination metadata", async () => {
            await createProject("Pagination Project One");
            await createProject("Pagination Project Two");

            const response = await request(app)
                .get("/api/v1/projects?page=1&limit=1")
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(200);
            expect(response.body.data.projects).toHaveLength(1);

            expect(response.body.data.pagination).toMatchObject({
                page: 1,
                limit: 1,
            });

            expect(response.body.data.pagination.total).toBeGreaterThanOrEqual(2);
            expect(response.body.data.pagination.totalPages).toBeGreaterThanOrEqual(2);
        });

        it("should filter projects by status", async () => {
            const activeProject = await createProject("Active Filter Project");

            await request(app)
                .post("/api/v1/projects")
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    name: "Archived Filter Project",
                    status: "ARCHIVED",
                })
                .expect(201);

            const response = await request(app)
                .get("/api/v1/projects?status=ACTIVE")
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(200);

            expect(
                response.body.data.projects.every(
                    (project: { status: string }) =>
                        project.status === "ACTIVE",
                ),
            ).toBe(true);

            expect(
                response.body.data.projects.some(
                    (project: { id: string }) =>
                        project.id === activeProject.id,
                ),
            ).toBe(true);
        });
    });

    describe("GET /api/v1/projects/:projectId", () => {
        it("should retrieve a project belonging to the authenticated workspace", async () => {
            const project = await createProject("Project To Retrieve");

            const response = await request(app)
                .get(`/api/v1/projects/${project.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(200);
            expect(response.body).toMatchObject({
                success: true,
                data: {
                    id: project.id,
                    name: "Project To Retrieve",
                },
            });
        });

        it("should return 404 for a nonexistent project", async () => {
            const response = await request(app)
                .get(`/api/v1/projects/${randomUUID()}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(404);
        });

        it("should not expose another user's project", async () => {
            const foreignProject = await createProject(
                "Private Project",
                otherUserAccessToken,
            );

            const response = await request(app)
                .get(`/api/v1/projects/${foreignProject.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(404);
        });
    });

    describe("PATCH /api/v1/projects/:projectId", () => {
        it("should update an active project", async () => {
            const project = await createProject("Original Project");

            const response = await request(app)
                .patch(`/api/v1/projects/${project.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    name: "Updated Project",
                    description: "Updated description",
                    status: "COMPLETED",
                });

            expect(response.status).toBe(200);

            expect(response.body.data).toMatchObject({
                id: project.id,
                name: "Updated Project",
                description: "Updated description",
                status: "COMPLETED",
            });
        });

        it("should preserve fields omitted from a partial update", async () => {
            const project = await createProject("Partial Update Project");

            const original = await prisma.project.findUniqueOrThrow({
                where: { id: project.id },
            });

            const response = await request(app)
                .patch(`/api/v1/projects/${project.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    name: "Renamed Project",
                });

            expect(response.status).toBe(200);
            expect(response.body.data.name).toBe("Renamed Project");
            expect(response.body.data.status).toBe(original.status);
            expect(response.body.data.description).toBe(original.description);
        });

        it("should clear nullable fields when explicitly set to null", async () => {
            const project = await createProject("Clear Fields Project");

            await prisma.project.update({
                where: { id: project.id },
                data: {
                    description: "Existing description",
                    startDate: new Date("2026-12-20T00:00:00.000Z"),
                    dueDate: new Date("2026-12-30T00:00:00.000Z"),
                },
            });

            const response = await request(app)
                .patch(`/api/v1/projects/${project.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    description: null,
                    startDate: null,
                    dueDate: null,
                });

            expect(response.status).toBe(200);
            expect(response.body.data.description).toBeNull();
            expect(response.body.data.startDate).toBeNull();
            expect(response.body.data.dueDate).toBeNull();
        });

        it("should reject an empty update body", async () => {
            const project = await createProject("Empty Update Project");

            const response = await request(app)
                .patch(`/api/v1/projects/${project.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({});

            expect(response.status).toBe(400);
        });

        it("should validate the effective date range during partial updates", async () => {
            const project = await createProject("Date Update Project");

            await prisma.project.update({
                where: { id: project.id },
                data: {
                    startDate: new Date("2026-12-20T00:00:00.000Z"),
                    dueDate: new Date("2026-12-30T00:00:00.000Z"),
                },
            });

            const response = await request(app)
                .patch(`/api/v1/projects/${project.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    startDate: "2026-12-31",
                });

            expect(response.status).toBe(400);

            const unchanged = await prisma.project.findUniqueOrThrow({
                where: { id: project.id },
            });

            expect(unchanged.startDate).toEqual(
                new Date("2026-12-20T00:00:00.000Z"),
            );
        });

        it("should not update another user's project", async () => {
            const foreignProject = await createProject(
                "Foreign Update Project",
                otherUserAccessToken,
            );

            const response = await request(app)
                .patch(`/api/v1/projects/${foreignProject.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .send({
                    name: "Unauthorized Update",
                });

            expect(response.status).toBe(404);

            const unchanged = await prisma.project.findUniqueOrThrow({
                where: { id: foreignProject.id },
            });

            expect(unchanged.name).toBe("Foreign Update Project");
        });
    });

    describe("DELETE /api/v1/projects/:projectId", () => {
        it("should soft-delete a project", async () => {
            const project = await createProject("Project To Delete");

            const response = await request(app)
                .delete(`/api/v1/projects/${project.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(200);
            expect(response.body).toMatchObject({
                success: true,
                message: "Project deleted successfully",
                data: {
                    id: project.id,
                },
            });

            const deleted = await prisma.project.findUniqueOrThrow({
                where: { id: project.id },
            });

            expect(deleted.deletedAt).not.toBeNull();

            const activeProject = await prisma.project.findFirst({
                where: {
                    id: project.id,
                    deletedAt: null,
                },
            });

            expect(activeProject).toBeNull();
        });

        it("should detach tasks and preserve their hierarchy", async () => {
            const project = await createProject("Project With Task Hierarchy");

            const parent = await prisma.task.create({
                data: {
                    workspaceId: (
                        await prisma.workspace.findFirstOrThrow({
                            where: { ownerId },
                        })
                    ).id,
                    projectId: project.id,
                    title: "Parent Task",
                },
            });

            const child = await prisma.task.create({
                data: {
                    workspaceId: parent.workspaceId,
                    projectId: project.id,
                    parentTaskId: parent.id,
                    title: "Child Task",
                },
            });

            const deletedTask = await prisma.task.create({
                data: {
                    workspaceId: parent.workspaceId,
                    projectId: project.id,
                    title: "Soft Deleted Task",
                    deletedAt: new Date(),
                },
            });

            const response = await request(app)
                .delete(`/api/v1/projects/${project.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(200);

            const preservedParent = await prisma.task.findUniqueOrThrow({
                where: { id: parent.id },
            });

            const preservedChild = await prisma.task.findUniqueOrThrow({
                where: { id: child.id },
            });

            const preservedDeletedTask =
                await prisma.task.findUniqueOrThrow({
                    where: { id: deletedTask.id },
                });

            expect(preservedParent.projectId).toBeNull();
            expect(preservedChild.projectId).toBeNull();
            expect(preservedChild.parentTaskId).toBe(parent.id);

            expect(preservedParent.deletedAt).toBeNull();
            expect(preservedChild.deletedAt).toBeNull();

            expect(preservedDeletedTask.projectId).toBeNull();
            expect(preservedDeletedTask.deletedAt).not.toBeNull();
        });

        it("should return 404 when deleting another user's project", async () => {
            const foreignProject = await createProject(
                "Foreign Delete Project",
                otherUserAccessToken,
            );

            const response = await request(app)
                .delete(`/api/v1/projects/${foreignProject.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(404);

            const unchanged = await prisma.project.findUniqueOrThrow({
                where: { id: foreignProject.id },
            });

            expect(unchanged.deletedAt).toBeNull();
        });

        it("should return 404 when deleting an already deleted project", async () => {
            const project = await createProject("Already Deleted Project");

            await request(app)
                .delete(`/api/v1/projects/${project.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`)
                .expect(200);

            const response = await request(app)
                .delete(`/api/v1/projects/${project.id}`)
                .set("Authorization", `Bearer ${ownerAccessToken}`);

            expect(response.status).toBe(404);
        });
    });
});
