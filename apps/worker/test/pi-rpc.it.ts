/**
 * 集成测试入口：真实 pi + 真实守卫 + 假 provider。场景实现拆在同目录的 it-*.ts，
 * 执行顺序保持与拆分前一致；公共启动 / 断言在 it-harness.ts。
 *
 *   pnpm --filter @phalanx/worker test:it
 */
import { rm, mkdir } from "node:fs/promises";
import { ROOT, failures } from "./it-harness";
import { scenarioHappy } from "./it-core";
import { scenarioError } from "./it-core";
import { scenarioEarlyExit } from "./it-core";
import { scenarioCompaction } from "./it-compaction";
import { scenarioStreaming } from "./it-streaming";
import { scenarioTreeNavigation } from "./it-tree-navigation";
import { scenarioSessionManagement } from "./it-session-management";
import { scenarioSkills } from "./it-skills";
import { scenarioMemoryTool } from "./it-memory";
import { scenarioFollowUpTool } from "./it-follow-ups";
import { scenarioDependencyTool } from "./it-dependencies";

await rm(ROOT, { recursive: true, force: true });
await mkdir(ROOT, { recursive: true });
await scenarioHappy();
await scenarioError();
await scenarioCompaction();
await scenarioStreaming();
await scenarioTreeNavigation();
await scenarioSessionManagement();
await scenarioSkills();
await scenarioMemoryTool();
await scenarioFollowUpTool();
await scenarioDependencyTool();
await scenarioEarlyExit();
await rm(ROOT, { recursive: true, force: true });

console.log(failures === 0 ? "\nALL PASSED" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
