const DEFAULT_LOCAL_CONTEXT_SIZE = 8192;
const DEFAULT_REMOTE_CONTEXT_SIZE = 32768;

function analysisContextSize(provider) {
  const configured = Number(provider?.contextSize);
  if (Number.isFinite(configured) && configured > 0) {
    return Math.floor(configured);
  }
  return provider?.source === "local_llama"
    ? DEFAULT_LOCAL_CONTEXT_SIZE
    : DEFAULT_REMOTE_CONTEXT_SIZE;
}

module.exports = {
  DEFAULT_LOCAL_CONTEXT_SIZE,
  DEFAULT_REMOTE_CONTEXT_SIZE,
  analysisContextSize,
};
