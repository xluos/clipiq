function startParallelStage({
  stage,
  timings,
  task,
  meta = {},
  now = Date.now,
}) {
  if (typeof task !== "function") {
    throw new TypeError("parallel stage task must be a function");
  }

  const startedAt = now();
  const state = {
    stage,
    startedAt,
    settled: false,
    promise: null,
  };

  state.promise = Promise.resolve()
    .then(task)
    .then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    )
    .finally(() => {
      state.settled = true;
      timings?.push({
        stage,
        durationMs: Math.max(0, now() - startedAt),
        meta: { ...meta, parallel: true },
      });
    });

  return state;
}

module.exports = { startParallelStage };
