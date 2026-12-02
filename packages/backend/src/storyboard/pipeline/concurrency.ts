/**
 * Bounded parallel execution for the per-scene stages.
 *
 * Concurrency here only schedules model calls: results come back in the input
 * order, so a scene's output never depends on which call finished first. The
 * limit exists because the LLM service serialises generation anyway, and a
 * constrained host should be able to run the pipeline fully serialized.
 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];

  const results = new Array<R>(items.length);
  let next = 0;

  const workers = Array.from(
    { length: Math.min(Math.max(1, Math.floor(limit) || 1), items.length) },
    async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        const item = items[index] as T;
        results[index] = await fn(item);
      }
    },
  );

  await Promise.all(workers);
  return results;
}
