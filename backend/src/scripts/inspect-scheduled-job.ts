
import { prisma } from "../config/database.js";

const JOB_ID = "b8c07df6-9b75-4e18-b290-816de53bc261";

async function main(): Promise<void> {
    // Inspect the scheduled job
    const job = await prisma.job.findUnique({
        where: {
            id: JOB_ID,
        },
    });

    console.log("\n========== JOB DETAILS ==========");
    console.log(job);

    // Inspect associated outbox events
    const events = await prisma.outboxEvent.findMany({
        where: {
            jobId: JOB_ID,
        },
        orderBy: {
            createdAt: "asc",
        },
    });

    console.log("\n========== OUTBOX EVENTS ==========");
    console.log(events);
}

main()
    .catch((error: unknown) => {
        console.error("Inspection failed:", error);
        throw error;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
