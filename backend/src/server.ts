import { env } from "./config/env.js";
import app from "./app.js";

const server = app.listen(env.PORT, () => {
    console.log(`TaskFlow API running on port ${env.PORT}`);
});

const shutdown = (signal: string) => {
    console.log(`${signal} received. Shutting down...`);

    server.close(() => {
        console.log("HTTP server closed");
        process.exit(0);
    });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
