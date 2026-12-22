export async function processWithConcurrency<T, R>(
    items: T[],
    concurrency: number,
    processor: (item: T) => Promise<R>,
): Promise<R[]> {
    if (!Number.isInteger(concurrency) || concurrency < 1) {
        throw new Error("Concurrency must be a positive integer");
    }

    const results = new Array<R>(items.length);
    let nextIndex = 0;

    const worker = async (): Promise<void> => {
        while (true) {
            const currentIndex = nextIndex++;

            if (currentIndex >= items.length) {
                return;
            }

            results[currentIndex] = await processor(items[currentIndex]!);
        }
    };

    const workerCount = Math.min(concurrency, items.length);

    await Promise.all(
        Array.from({ length: workerCount }, () => worker()),
    );

    return results;
}