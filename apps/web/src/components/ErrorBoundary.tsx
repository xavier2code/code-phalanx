/** 分层错误边界:页面级(保留侧栏/顶栏)与根级(登录前/整树兜底)。
 *
 * - resetKey 变化(通常传 pathname)自动清除错误态——页面崩溃后切到
 *   其他路由即可恢复,无需强制刷新。
 * - 识别动态 import 失败(chunk hash 过期)→ 引导刷新加载新版本,
 *   不再展示无意义的"重试"。
 * - 兜底 UI 自带错误码与复制详情,方便反馈;不依赖 Router/Toaster,
 *   根级使用也安全。
 */

import { AlertCircle, Copy, RefreshCw, RotateCcw } from 'lucide-react'
import { Component, type ErrorInfo, type ReactNode } from 'react'

import { Button } from './ui/button'

/** 部署后旧 chunk 失效的典型错误(浏览器差异文案)。 */
function isChunkLoadError(error: Error): boolean {
  return /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|error loading dynamically imported module/i.test(
    error.message,
  )
}

function newErrorId(): string {
  return Math.random().toString(36).slice(2, 10).toUpperCase()
}

interface Props {
  children: ReactNode
  /** page:内容区兜底(壳保留);root:整页兜底(无 Router/Toaster 依赖) */
  scope?: 'page' | 'root'
  /** 变化时自动清除错误态(通常传 location.pathname) */
  resetKey?: unknown
  /** 点击重试时额外回调(如重置 react-query 查询缓存) */
  onReset?: () => void
  /** 错误上报钩子(默认 console.error;可接外部监控) */
  onError?: (error: Error, info: ErrorInfo, errorId: string) => void
}

interface State {
  error: Error | null
  errorId: string | null
  copyState: 'idle' | 'ok' | 'fail'
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, errorId: null, copyState: 'idle' }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error, errorId: newErrorId(), copyState: 'idle' }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const id = this.state.errorId ?? 'UNKNOWN'
    if (this.props.onError) {
      this.props.onError(error, info, id)
    } else {
      console.error(`[ErrorBoundary ${id}]`, error, info.componentStack)
    }
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null, errorId: null, copyState: 'idle' })
    }
  }

  private handleReset = () => {
    this.props.onReset?.()
    this.setState({ error: null, errorId: null, copyState: 'idle' })
  }

  private handleCopy = () => {
    const { error, errorId } = this.state
    if (!error) return
    const details = [
      `errorId: ${errorId}`,
      `route: ${window.location.pathname}${window.location.search}`,
      `message: ${error.message}`,
      `stack: ${error.stack ?? '(no stack)'}`,
      `ua: ${navigator.userAgent}`,
    ].join('\n')
    navigator.clipboard
      ?.writeText(details)
      .then(() => this.setState({ copyState: 'ok' }))
      .catch(() => this.setState({ copyState: 'fail' }))
  }

  render() {
    const { error, errorId, copyState } = this.state
    if (!error) return this.props.children

    const root = this.props.scope === 'root'
    const chunk = isChunkLoadError(error)
    const title = chunk ? '应用已更新' : root ? '应用出现异常' : '页面出现异常'
    const message = chunk
      ? '检测到新版本前端资源,当前页面引用的旧文件已失效,刷新后即可继续。'
      : error.message || '未知错误'

    return (
      <div
        role="alert"
        className={`flex flex-col items-center justify-center gap-3 p-6 text-center ${
          root ? 'min-h-svh bg-background' : 'min-h-[50vh]'
        }`}
      >
        <AlertCircle className="h-8 w-8 text-destructive/70" />
        <p className="text-sm font-medium">{title}</p>
        <p className="max-w-md text-xs text-muted-foreground">{message}</p>
        <p className="text-[11px] text-muted-foreground/70">错误码 {errorId}</p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {!chunk && !root && (
            <Button size="sm" onClick={this.handleReset}>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              重试(留在当前页)
            </Button>
          )}
          <Button
            size="sm"
            variant={chunk || root ? 'default' : 'outline'}
            onClick={() => window.location.reload()}
          >
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            刷新页面
          </Button>
          <Button size="sm" variant="ghost" onClick={this.handleCopy}>
            <Copy className="mr-1.5 h-3.5 w-3.5" />
            {copyState === 'ok'
              ? '已复制'
              : copyState === 'fail'
                ? '复制失败'
                : '复制详情'}
          </Button>
          {!root && (
            <Button size="sm" variant="ghost" asChild>
              <a href="/">返回工作台</a>
            </Button>
          )}
        </div>
      </div>
    )
  }
}
