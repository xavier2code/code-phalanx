/**
 * 把 run 的 error_code 翻译成非技术用户能执行的下一步。
 * 错误码由 worker 写入 runs.error_code；errorMessage 是技术细节，本函数给行动建议。
 */
const ADVICE: Record<string, string> = {
  agent_error: "模型调用失败。请到「设置」检查模型 Key 是否有效、额度是否充足、模型名是否正确，然后重试。",
  no_response: "模型没有返回任何内容。请稍后重试，或到「设置」更换模型。",
  no_changes: "模型没有修改任何文件。请把提示词写得更具体一些（页面结构、要展示的数据、需要的交互），然后重试。",
  pi_exited: "生成进程异常退出。请重试；若反复出现，请联系管理员查看 worker 日志。",
  budget_exceeded: "本次生成超出费用 / token / 轮次上限。请减少材料数量、把任务拆小，或联系管理员提高上限。",
  timeout: "生成超时。请减少材料、缩小需求范围后重试。",
  build_failed: "独立构建未通过。平台已尝试让模型自动修复；若仍失败，请重试或简化页面需求。",
  gate_failed: "页面未通过发布验收（外链、路由、中文或交互要求）。平台已尝试自动修复；若仍失败，请调整提示词后重试。",
  credential_missing: "模型 Key 已被删除。请到「设置」重新配置并设为默认，然后重试。",
  prompt_rejected: "提示词未被接受。请调整提示词后重试。",
  worker_restarted: "服务重启导致本次生成中断。请重新发起生成。",
  version_source_missing: "该版本没有源码包，无法恢复。请换一个版本，或重新生成。",
  aborted: "生成被中止。请重试。",
  internal: "生成失败。请重试；若反复失败，请联系管理员查看 worker 日志。",
};

/** 返回该错误码对应的行动建议；未知错误码给通用建议 */
export function runFailureAdvice(errorCode?: string | null): string {
  if (!errorCode) return "请重试；若反复失败，请联系管理员。";
  return ADVICE[errorCode] ?? "请重试；若反复失败，请联系管理员。";
}
