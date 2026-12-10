
import express from "express";
import authRoutes from "./modules/auth/auth.routes.js";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { pinoHttp } from "pino-http";
import logger from "./config/logger.js";

import { errorHandler } from "./middleware/error.middleware.js";

const app = express();

// Security headers and request logging
app.use(pinoHttp({ logger }));
app.use(helmet());

// CORS configuration
app.use(
    cors({
        origin: process.env.FRONTEND_URL || "http://localhost:5173",
        credentials: true,
    })
);

app.use(express.json({ limit: "10kb" }));
app.use(cookieParser());

// Health check
app.get("/api/v1/health", (_req, res) => {
    res.status(200).json({
        success: true,
        message: "TaskFlow API is running",
        timestamp: new Date().toISOString(),
    });
});

// Authentication routes
app.use("/api/v1/auth", authRoutes);

// Handle unknown routes
app.use((_req, res) => {
    res.status(404).json({
        success: false,
        message: "Route not found",
    });
});

// Global error handler — MUST be registered last
app.use(errorHandler);

export default app;
