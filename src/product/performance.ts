const BOOTSTRAP_MARK = "clipiq:renderer-bootstrap";
const FIRST_ROUTE_MEASURE = "clipiq:bootstrap-to-first-route";
const PERFORMANCE_BASELINE_KEY = "clipiq-performance-baseline-v1";

function canMeasure(): boolean {
  return typeof performance !== "undefined" && typeof performance.mark === "function";
}

export function markRendererBootstrap(): void {
  if (!canMeasure()) return;
  performance.mark(BOOTSTRAP_MARK);
}

export function markRouteInteractive(routeKey: string): void {
  if (!canMeasure()) return;
  const markName = `clipiq:route-interactive:${routeKey}`;
  performance.mark(markName);
  if (performance.getEntriesByName(FIRST_ROUTE_MEASURE).length === 0) {
    performance.measure(FIRST_ROUTE_MEASURE, BOOTSTRAP_MARK, markName);
  }
  persistPerformanceBaseline(routeKey);
}

function persistPerformanceBaseline(routeKey?: string): void {
  if (!canMeasure() || typeof localStorage === "undefined") return;
  const memory = (performance as Performance & {
    memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
  }).memory;
  const measures = performance.getEntriesByType("measure")
    .filter((entry) => entry.name.startsWith("clipiq:"))
    .slice(-30)
    .map((entry) => ({ name: entry.name, durationMs: Math.round(entry.duration * 10) / 10 }));
  try {
    localStorage.setItem(PERFORMANCE_BASELINE_KEY, JSON.stringify({
      capturedAt: new Date().toISOString(),
      routeKey,
      measures,
      memory: memory ? {
        usedJSHeapBytes: memory.usedJSHeapSize,
        totalJSHeapBytes: memory.totalJSHeapSize,
        limitBytes: memory.jsHeapSizeLimit,
      } : undefined,
    }));
  } catch {
    // Performance telemetry is best-effort and remains local-only.
  }
}

export async function measureAsync<T>(name: string, task: () => Promise<T>): Promise<T> {
  if (!canMeasure()) return task();
  const start = `clipiq:${name}:start`;
  const end = `clipiq:${name}:end`;
  performance.mark(start);
  try {
    return await task();
  } finally {
    performance.mark(end);
    performance.measure(`clipiq:${name}`, start, end);
    performance.clearMarks(start);
    performance.clearMarks(end);
    persistPerformanceBaseline();
  }
}
