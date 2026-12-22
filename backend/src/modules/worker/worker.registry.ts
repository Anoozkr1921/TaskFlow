
import type { JobHandler } from "./worker.types.js";

const handlers = new Map<string, JobHandler>();

function normalizeHandlerType(type: string): string {
    const normalizedType = type.trim();

    if (!normalizedType) {
        throw new Error("Handler type cannot be empty");
    }

    return normalizedType;
}

export const workerRegistry = {
    registerHandler(type: string, handler: JobHandler): void {
        const normalizedType = normalizeHandlerType(type);

        if (handlers.has(normalizedType)) {
            throw new Error(
                `Handler already registered for job type: ${normalizedType}`,
            );
        }

        handlers.set(normalizedType, handler);
    },

    getHandler(type: string): JobHandler | undefined {
        return handlers.get(normalizeHandlerType(type));
    },

    hasHandler(type: string): boolean {
        return handlers.has(normalizeHandlerType(type));
    },
};
