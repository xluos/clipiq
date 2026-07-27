#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  validateEditorialCases,
  type EditorialCasesValidationIssue,
} from "../electron/editorial/editorial-cases";
import type { VlogEvaluationDatasetManifest } from "../electron/editing/vlog-evaluation-dataset";

function usage(): string {
  return [
    "用法：npm run vlog:validate-editorial-cases -- <editorial-cases.json> <vlog-dataset.json> [--json]",
    "",
    "editorial-cases.json 只引用 vlog dataset 中的 material key 和源时间范围。",
    "命令验证结构、引用、时间边界、Setup/Payoff 顺序和 Dev/Holdout 隔离，不修改素材。",
  ].join("\n");
}

async function readJson(filePath: string): Promise<unknown> {
  const content = await readFile(filePath, "utf8");
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(
      `${filePath} 不是合法 JSON：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function printIssue(
  label: "错误" | "警告",
  issue: EditorialCasesValidationIssue,
): void {
  const context = [
    issue.caseId ? `case=${issue.caseId}` : "",
    issue.materialKey ? `material=${issue.materialKey}` : "",
  ].filter(Boolean).join(" ");
  console.log(
    `${label} ${issue.code} ${issue.path}`
    + `${context ? ` (${context})` : ""}：${issue.message}`,
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log(usage());
    return;
  }
  const jsonOutput = args.includes("--json");
  const positional = args.filter((argument) => !argument.startsWith("-"));
  const unknownOptions = args.filter((argument) =>
    argument.startsWith("-")
    && !["--json", "--help", "-h"].includes(argument));
  if (unknownOptions.length > 0) {
    console.error(`未知选项：${unknownOptions.join(", ")}`);
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (positional.length !== 2) {
    console.error(usage());
    process.exitCode = 2;
    return;
  }

  const casesPath = path.resolve(positional[0]);
  const datasetPath = path.resolve(positional[1]);
  try {
    const [casesValue, datasetValue] = await Promise.all([
      readJson(casesPath),
      readJson(datasetPath),
    ]);
    const result = validateEditorialCases(
      casesValue,
      datasetValue as VlogEvaluationDatasetManifest,
    );
    const report = {
      casesPath,
      datasetPath,
      ...result,
    };
    if (jsonOutput) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        `${result.valid ? "通过" : "失败"}`
        + ` · ${result.manifestId || "(missing id)"}`
        + ` · dataset ${result.datasetId || "(missing id)"}`,
      );
      if (result.digest) console.log(`digest ${result.digest}`);
      result.errors.forEach((issue) => printIssue("错误", issue));
      result.warnings.forEach((issue) => printIssue("警告", issue));
      console.log(`错误 ${result.errors.length} · 警告 ${result.warnings.length}`);
    }
    if (!result.valid) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}

void main();
