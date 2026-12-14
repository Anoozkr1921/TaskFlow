
import { config } from "dotenv";

const result = config({
    path: ".env.test",
    override: true,
    quiet: true,
});

if (result.error) {
    throw new Error("Failed to load .env.test");
}

if (process.env.NODE_ENV !== "test") {
    throw new Error("Jest must run with NODE_ENV=test");
}

if (!process.env.DATABASE_URL || !process.env.DATABASE_URL_UNPOOLED) {
    throw new Error("Test database configuration is missing");
}

