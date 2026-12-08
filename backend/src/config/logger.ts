
import pino from "pino";

const logger = pino({
    level: process.env.NODE_ENV === "production" ? "info" : "debug",

    redact: {
        paths: [
            "password",
            "token",
            "authorization",
            "req.headers.authorization",
            "req.headers.cookie"
        ],
        censor: "[REDACTED]"
    }
});

export default logger;
