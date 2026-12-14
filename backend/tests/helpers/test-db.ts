
import { prisma } from "../../src/config/database.js";

const TEST_EMAIL_PREFIX = "integration-test-";

export const createTestEmail = (): string => {
    return `${TEST_EMAIL_PREFIX}${crypto.randomUUID()}@taskflow.test`;
};

export const cleanupTestDatabase = async (): Promise<void> => {
    await prisma.user.deleteMany({
        where: {
            email: {
                startsWith: TEST_EMAIL_PREFIX,
            },
        },
    });
};
