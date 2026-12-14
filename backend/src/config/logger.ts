
import pino from "pino";

const logger = pino({
    level: process.env.NODE_ENV === "production" ? "info" : "debug",

    redact: {
        paths: [
            "password",
            "token",
            "authorization",

            // Request headers
            "req.headers.authorization",
            "req.headers.cookie",
            "req.headers['set-cookie']",

            // Response headers
            "res.headers['set-cookie']",
            "res.headers['Set-Cookie']",
            "res.headers.cookie",
            "res.headers.authorization",
        ],
        censor: "[REDACTED]",
    },
});

export default logger;
