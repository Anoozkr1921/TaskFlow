export class PermanentDispatchError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PermanentDispatchError";

        Object.setPrototypeOf(this, PermanentDispatchError.prototype);
    }
}