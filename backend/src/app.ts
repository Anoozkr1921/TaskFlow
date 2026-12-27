
import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { pinoHttp } from "pino-http";

import { env } from "./config/env.js";
import logger from "./config/logger.js";

import authRoutes from "./modules/auth/auth.routes.js";
import jobsRoutes from "./modules/jobs/jobs.routes.js";
import projectsRoutes from "./modules/projects/project.routes.js";

import { errorHandler } from "./middleware/error.middleware.js";

const app = express();

// Request logging
app.use(pinoHttp({ logger }));

// Security headers
app.use(helmet());

// CORS configuration
app.use(
    cors({
        origin: env.FRONTEND_URL,
        credentials: true,
    }),
);

// Request parsing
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

// Job routes
app.use("/api/v1/jobs", jobsRoutes);

// Project routes
app.use("/api/v1/projects", projectsRoutes);

// Handle unknown routes
app.use((_req, res) => {
    res.status(404).json({
        success: false,
        message: "Route not found",
    });
});

// Global error handler — must be registered last
app.use(errorHandler);

export default app;
