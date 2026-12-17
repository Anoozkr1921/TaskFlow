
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

    // 2. Find jobs belonging to those users.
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
        // 3. Delete outbox events first (Job relation uses Restrict).
        await prisma.outboxEvent.deleteMany({
            where: {
                jobId: {
                    in: jobIds,
                },
            },
        });

        // 4. Delete jobs.
        // JobLogs and IdempotencyRecords are cascade-deleted.
        await prisma.job.deleteMany({
            where: {
                id: {
                    in: jobIds,
                },
            },
        });
    }

    // 5. Delete users.
    // RefreshTokens and other cascading relations are handled by the database.
    await prisma.user.deleteMany({
        where: {
            id: {
                in: userIds,
            },
        },
    });
};
