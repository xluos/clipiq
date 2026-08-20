const { spawnSync } = require("node:child_process");

const npmCli = process.env.npm_execpath;
const steps = [
  { label: "类型检查", args: ["run", "lint"] },
  {
    label: "Beta 核心回归",
    args: [
      "test", "--", "--run",
      "test/contract.test.ts",
      "test/task-queue.test.ts",
      "test/understanding-search.test.ts",
      "test/edit-plan-feedback.test.ts",
      "test/proxy-renderer.test.ts",
      "test/jianying-exporter.test.ts",
      "electron/repositories/analysis-repository.test.ts",
      "electron/ipc-error.test.ts",
      "electron/beta-feedback.test.ts",
      "src/lib/ipc-error.test.ts",
      "src/features/studio/create-session.test.ts",
      "src/features/studio/studio-workflow.test.ts",
      "src/features/studio/studio-capabilities.test.ts",
    ],
  },
  { label: "生产构建", args: ["run", "build"] },
  { label: "renderer 包体预算", args: ["run", "bundle:check"] },
];

for (const step of steps) {
  console.log(`\n[beta-check] ${step.label}`);
  const result = npmCli
    ? spawnSync(process.execPath, [npmCli, ...step.args], { stdio: "inherit", shell: false })
    : spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", step.args, {
      stdio: "inherit",
      shell: process.platform === "win32",
    });
  if (result.error) console.error(`[beta-check] ${step.label} 无法启动: ${result.error.message}`);
  if (result.status !== 0) process.exit(result.status || 1);
}
console.log("\n[beta-check] 核心发布门禁通过");
