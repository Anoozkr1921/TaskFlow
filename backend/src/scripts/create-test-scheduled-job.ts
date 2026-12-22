import { randomUUID } from "node:crypto";
import { prisma } from "../config/database.js";
import {
    JobStatus,
    UserRole,
    UserStatus,
} from "../generated/prisma/enums.js";

async function main(): Promise<void> {
    const user = await prisma.user.create({
        data: {
            name: "Scheduler Manual Test",
            email: `scheduler-manual-${randomUUID()}@taskflow.test`,
            passwordHash: "not-used-for-this-test",
            role: UserRole.USER,
            status: UserStatus.ACTIVE,
        },
    });

    const job = await prisma.job.create({
        data: {
            userId: user.id,
            type: "SCHEDULER_MANUAL_TEST",
            queueName: "default",
            payload: {
                message: "Testing the independent scheduler process",
            },
            status: JobStatus.SCHEDULED,
            scheduledAt: new Date(Date.now() - 60_000),
        },
    });

    console.log("Test scheduled job created:");
    console.log({
        jobId: job.id,
        userId: user.id,
        email: user.email,
        status: job.status,
        scheduledAt: job.scheduledAt,
    });
}

main()
    .catch((error: unknown) => {
        console.error("Failed to create test job:", error);
        throw error;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
