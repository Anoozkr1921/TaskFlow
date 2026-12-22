
interface LeaseHeartbeatOptions {
    intervalMs: number;
    renewLease: () => Promise<boolean>;
}

interface LeaseHeartbeatResult<T> {
    value: T;
    leaseLost: boolean;
}

function waitForInterval(
    intervalMs: number,
    signal: AbortSignal,
): Promise<void> {
    return new Promise((resolve) => {
        let timer: ReturnType<typeof setTimeout>;

        const finish = (): void => {
            clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            resolve();
        };

        timer = setTimeout(finish, intervalMs);
        signal.addEventListener("abort", finish, { once: true });

        if (signal.aborted) {
            finish();
        }
    });
}

export async function runWithLeaseHeartbeat<T>(
    operation: () => Promise<T>,
    options: LeaseHeartbeatOptions,
): Promise<LeaseHeartbeatResult<T>> {
    if (!Number.isInteger(options.intervalMs) || options.intervalMs < 1) {
        throw new Error("Heartbeat interval must be a positive integer");
    }

    const controller = new AbortController();

    let leaseLost = false;
    let heartbeatError: unknown;

    const heartbeat = async (): Promise<void> => {
        while (!controller.signal.aborted) {
            await waitForInterval(
                options.intervalMs,
                controller.signal,
            );

            if (controller.signal.aborted) {
                return;
            }

            try {
                const renewed = await options.renewLease();

                if (!renewed) {
                    leaseLost = true;
                    return;
                }
            } catch (error) {
                heartbeatError = error;
                return;
            }
        }
    };

    const heartbeatPromise = heartbeat();

    let operationValue!: T;
    let operationError: unknown;
    let operationFailed = false;

    try {
        operationValue = await operation();
    } catch (error) {
        operationFailed = true;
        operationError = error;
    } finally {
        controller.abort();
        await heartbeatPromise;
    }

    if (heartbeatError !== undefined) {
        throw heartbeatError;
    }

    if (leaseLost) {
        return {
            value: operationValue,
            leaseLost: true,
        };
    }

    if (operationFailed) {
        throw operationError;
    }

    return {
        value: operationValue,
        leaseLost: false,
    };
}
