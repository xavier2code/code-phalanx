import { npmAdapter } from "./dependency-adapter-npm";
import { mavenAdapter } from "./dependency-adapter-maven";
import { gradleAdapter } from "./dependency-adapter-gradle";
import { goAdapter } from "./dependency-adapter-go";
import type { DependencyAdapter, DependencyRepositoryRow } from "./dependency-repositories";

const adapters = new Map<string, DependencyAdapter>([[npmAdapter.ecosystem, npmAdapter], [mavenAdapter.ecosystem, mavenAdapter], [gradleAdapter.ecosystem, gradleAdapter], [goAdapter.ecosystem, goAdapter]]);

export function registerDependencyAdapter(adapter: DependencyAdapter): void {
  adapters.set(adapter.ecosystem, adapter);
}

export function getDependencyAdapter(ecosystem: DependencyRepositoryRow["ecosystem"]): DependencyAdapter {
  const adapter = adapters.get(ecosystem);
  if (!adapter) throw new Error(`当前尚未启用 ${ecosystem} 依赖适配器`);
  return adapter;
}
