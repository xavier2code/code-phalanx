/**
 * 容器加固 flag 的唯一来源：deploy/hardening.json。
 *
 * worker（sandbox.ts / convert.ts）与 deploy/smoke_runner.py 都从这里读。
 * 之前两边各硬编码一份：改了一边另一边不会报错，CI 反而会一直绿——
 * test/hardening.test.ts 断言两侧拼装结果逐字节相同。
 */
import spec from "../../../deploy/hardening.json" with { type: "json" };

export type HardeningPurpose = keyof typeof spec.purposes;

/** 原始配置（测试断言策略用） */
export const HARDENING_SPEC = spec;

/** 必须与 runner 镜像里的运行用户一致 */
export const RUNNER_UID: number = spec.uid;
export const RUNNER_GID: number = spec.gid;

/** 按用途拼出 `docker run` 的加固参数（不含内存/CPU/挂载/用户，那些由调用方按场景给） */
export function hardenedArgs(purpose: HardeningPurpose): string[] {
  const p = spec.purposes[purpose];
  const network = p.network === null ? [] : ["--network", p.network];
  return [...network, ...spec.common, "--pids-limit", String(p.pidsLimit), ...p.extra];
}

/** 每个用途都不可妥协的 flag（策略断言用） */
export const REQUIRED_FLAGS = ["--read-only", "--cap-drop", "--security-opt", "--pids-limit"] as const;
