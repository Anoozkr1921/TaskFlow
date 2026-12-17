
export type JsonValue =
    | string
    | number
    | boolean
    | null
    | JsonValue[]
    | { [key: string]: JsonValue };

function validateJsonValue(
    value: unknown,
    ancestors: Set<object>,
): void {
    if (
        value === null ||
        typeof value === "string" ||
        typeof value === "boolean"
    ) {
        return;
    }

    if (typeof value === "number") {
        if (!Number.isFinite(value)) {
            throw new Error("JSON cannot contain NaN or Infinity");
        }

        return;
    }

    if (typeof value !== "object") {
        throw new Error(`Unsupported JSON value: ${typeof value}`);
    }

    if (ancestors.has(value)) {
        throw new Error("Circular references are not valid JSON");
    }

    if (Object.getPrototypeOf(value) !== Object.prototype &&
        !Array.isArray(value)) {
        throw new Error("Only plain objects and arrays are valid JSON");
    }

    ancestors.add(value);

    try {
        if (Array.isArray(value)) {
            for (const item of value) {
                validateJsonValue(item, ancestors);
            }
        } else {
            for (const item of Object.values(value)) {
                validateJsonValue(item, ancestors);
            }
        }
    } finally {
        ancestors.delete(value);
    }
}

export function serializeJson(value: JsonValue): string {
    validateJsonValue(value, new Set());

    const serialized = JSON.stringify(value);

    if (serialized === undefined) {
        throw new Error("Unable to serialize value as JSON");
    }

    return serialized;
}
