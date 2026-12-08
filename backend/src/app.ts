import express from "express";
import cors from "cors";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import logger from "./config/logger.js";

import { errorHandler } from "./middleware/error.middleware.js";

const app = express();

// Security headers
app.use(helmet());

app.use(
    pinoHttp({
        logger: logger
    })
);
// Browser cross-origin policy
app.use(
    cors({
        origin: process.env.FRONTEND_URL || "http://localhost:5173",
        credentials: true,
    })
);

// Parse incoming JSON
app.use(express.json({ limit: "10kb" }));

// Health check endpoint
app.get("/api/v1/health", (_req, res) => {
    res.status(200).json({
        success: true,
        message: "TaskFlow API is running",
        timestamp: new Date().toISOString(),
    });
});

// Handle unknown routes
app.use((_req, res) => {
    res.status(404).json({
        success: false,
        message: "Route not found",
    });
    // Global error handler
    app.use(errorHandler);

});

export default app;
