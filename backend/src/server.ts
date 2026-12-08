
import "dotenv/config";
import app from "./app.js";

const PORT = Number(process.env.PORT) || 5000;

const server = app.listen(PORT, () => {
    console.log(`TaskFlow API running on port ${PORT}`);
});

// Graceful shutdown
const shutdown = (signal: string) => {
    console.log(`${signal} received. Shutting down...`);

    server.close(() => {
        console.log("HTTP server closed");
        process.exit(0);
    });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
