import { Sparkles } from "lucide-react";

// 模板占位页：实际运行时由 agent 根据用户提示词和材料替换
export default function App() {
  return (
    <main className="mx-auto grid min-h-screen max-w-3xl place-items-center px-6">
      <div className="space-y-3 text-center">
        <Sparkles className="mx-auto h-8 w-8 text-slate-400" />
        <h1 className="text-2xl font-semibold">Agent 项目模板</h1>
        <p className="text-sm text-slate-500">等待生成内容</p>
      </div>
    </main>
  );
}
