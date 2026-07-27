import * as path from "node:path";

function safeFilenamePart(value: string, fallback: string, limit: number): string {
  return String(value || fallback)
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit) || fallback;
}

export function buildManagedVideoEditingRoot(userDataPath: string): string {
  return path.join(path.resolve(userDataPath), "videos", "_editing");
}

export function buildManagedVideoExportPath(input: {
  userDataPath: string;
  sessionId: string;
  goal: string;
  planId: string;
  renderDigest: string;
}): string {
  const safeSessionId = safeFilenamePart(
    input.sessionId,
    "session",
    80,
  ).replace(/\s/g, "-");
  const safeGoal = safeFilenamePart(input.goal, "ClipIQ", 80);
  const safePlanId = safeFilenamePart(input.planId, "plan", 80);
  const safeDigest = String(input.renderDigest || "render")
    .replace(/[^A-Za-z0-9]/g, "")
    .slice(0, 8) || "render";
  return path.join(
    path.resolve(input.userDataPath),
    "videos",
    "_exports",
    safeSessionId,
    `${safeGoal}-${safePlanId.slice(-8)}-${safeDigest}.mp4`,
  );
}
