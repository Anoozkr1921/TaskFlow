
import { randomUUID } from "node:crypto";
import { prisma } from "../../src/config/database.js";

const DEFAULT_TEST_EMAIL_PREFIX = "integration-test-";

export const createTestEmail = (
    prefix: string = DEFAULT_TEST_EMAIL_PREFIX
): string => {
    return `${prefix}${randomUUID()}@taskflow.test`;
};

export const cleanupTestDatabase = async (
    prefix: string = DEFAULT_TEST_EMAIL_PREFIX
): Promise<void> => {
    // 1. Find users belonging to this test suite.
    const testUsers = await prisma.user.findMany({
        where: {
            email: {
                startsWith: prefix,
            },
        },
        select: {
            id: true,
        },
    });

    const userIds = testUsers.map((user) => user.id);

    if (userIds.length === 0) {
        return;
    }

    // 2. Delete jobs and their restricted outbox relations.
    const testJobs = await prisma.job.findMany({
        where: {
            userId: {
                in: userIds,
            },
        },
        select: {
            id: true,
        },
    });

    const jobIds = testJobs.map((job) => job.id);

    if (jobIds.length > 0) {
        await prisma.outboxEvent.deleteMany({
            where: {
                jobId: {
                    in: jobIds,
                },
            },
        });

        await prisma.job.deleteMany({
            where: {
                id: {
                    in: jobIds,
                },
            },
        });
    }

    // 3. Find workspaces owned by these users.
    const workspaces = await prisma.workspace.findMany({
        where: {
            ownerId: {
                in: userIds,
            },
        },
        select: {
            id: true,
        },
    });

    const workspaceIds = workspaces.map((workspace) => workspace.id);

    if (workspaceIds.length > 0) {
        // 4. Delete tasks from the leaves upward.
        // The self-referencing parent relation uses ON DELETE RESTRICT.
        while (true) {
            const deleted = await prisma.task.deleteMany({
                where: {
                    workspaceId: {
                        in: workspaceIds,
                    },
                    subtasks: {
                        none: {},
                    },
                },
            });

            if (deleted.count === 0) {
                const remaining = await prisma.task.count({
                    where: {
                        workspaceId: {
                            in: workspaceIds,
                        },
                    },
                });

                if (remaining > 0) {
                    throw new Error(
                        `Test cleanup could not delete ${remaining} remaining tasks. ` +
                        "Check for an invalid task hierarchy."
                    );
                }

                break;
            }
        }

        // 5. Delete projects after all their tasks are physically deleted.
        await prisma.project.deleteMany({
            where: {
                workspaceId: {
                    in: workspaceIds,
                },
            },
        });

        // 6. Delete workspaces after their productivity data is removed.
        await prisma.workspace.deleteMany({
            where: {
                id: {
                    in: workspaceIds,
                },
            },
        });
    }

    // 7. Delete users last.
    // RefreshTokens and other cascading relations are handled by the database.
    await prisma.user.deleteMany({
        where: {
            id: {
                in: userIds,
            },
        },
    });
};
