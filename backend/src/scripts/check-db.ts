
import { prisma } from "../config/database.js";

async function checkDatabase() {
    try {
        const result = await prisma.$queryRaw<
            { database_name: string; current_time: string }[]
        >`
      SELECT
        current_database()::text AS database_name,
        current_timestamp::text AS current_time;
    `;

        console.log("Database connection successful!");
        console.log("Database:", result[0].database_name);
        console.log("Time:", result[0].current_time);
    } catch (error) {
        console.error("Database connection failed:", error);
        process.exitCode = 1;
    } finally {
        await prisma.$disconnect();
    }
}

checkDatabase();
