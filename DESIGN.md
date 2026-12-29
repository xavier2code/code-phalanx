---
version: "1.0"
name: Code Phalanx Design
scope: apps/web (React 19 + Vite 7 + Tailwind v4 + Radix primitives)
source-of-truth:
  - apps/web/src/index.css            # 色板 / 圆角 / 阴影 / 动效 token 唯一定义点
  - apps/web/src/lib/status.ts        # 状态 → 文案 + Badge variant 唯一映射
  - apps/web/src/components/ui/       # 基础组件，页面不重复造控件
description: "Code Phalanx 多人协作 Agent 开发平台界面：暗色默认、靛蓝品牌主色、清晰的项目协作与运行反馈；全站 token 化，禁止平行色板。"

colors:
  brand:
    primary: var(--primary)                  # light oklch(0.52 0.19 262) / dark oklch(0.72 0.16 262)
    primary-foreground: var(--primary-foreground)
    ink: var(--brand-ink)                    # oklch(0.194 0.055 283)，恒定深靛蓝；登录 / 注册全屏底色与系统暗色背景同源
    secondary: var(--secondary)
    secondary-foreground: var(--secondary-foreground)
    accent: var(--accent)
    accent-foreground: var(--accent-foreground)
  surface:
    background: var(--background)
    card: var(--card)
    popover: var(--popover)
    muted: var(--muted)
  text:
    foreground: var(--foreground)
    muted-foreground: var(--muted-foreground)
    card-foreground: var(--card-foreground)
  line:
    border: var(--border)
    input: var(--input)
    ring: var(--ring)
  semantic:
    success: var(--success)
    success-foreground: var(--success-foreground)
    warning: var(--warning)
    warning-foreground: var(--warning-foreground)
    warning-strong: var(--warning-strong)     # 普通背景上的警告文字 / 图标（--warning 太亮，只做 Badge 底色）
    info: var(--info)
    info-foreground: var(--info-foreground)
    destructive: var(--destructive)
    destructive-foreground: var(--destructive-foreground)
  chart:
    chart-1: var(--chart-1)
    chart-2: var(--chart-2)
    chart-3: var(--chart-3)
    chart-4: var(--chart-4)
    chart-5: var(--chart-5)
  heat:
    heat-0: var(--heat-0)                    # 无消耗格（中性底）
    heat-1: var(--heat-1)                    # 低
    heat-2: var(--heat-2)
    heat-3: var(--heat-3)
    heat-4: var(--heat-4)                    # 当前范围单日峰值

typography:
  font-family: "Inter Variable, -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Source Han Sans SC', 'Noto Sans SC', sans-serif"
  features: "kern, tnum, cv05"
  page-title: "text-2xl font-semibold"        # 仅经 PageHeader 渲染
  card-title: "text-base"
  body: "text-sm"
  meta: "text-xs text-muted-foreground"
  metric: "text-2xl font-semibold tabular-nums"

rounded:
  base: 0.875rem                             # --radius
  card: "rounded-xl"                         # 卡片 / 弹层 / 浮层
  block: "rounded-lg"                        # 嵌套块 / 列表行 / 代码块 / 选择卡
  control: "rounded-md"                      # 按钮 / 输入框 / Composer 内联控件
  badge: "rounded-full"                      # 仅 Badge / 进度条 / 头像

spacing:
  page-sections: space-y-6                   # 页面大区块
  card-blocks: space-y-3                     # 卡片内子块
  width-page: max-w-7xl                      # 全站页面统一宽度（App shell）

shadows:
  soft: var(--shadow-soft)                   # 浮雕卡片默认阴影：浅色为定向双色（右下深影 + 左上高光，新拟态）；暗色为顶部 1px 高光 + 极细内缘 + 深投影
  lift: var(--shadow-lift)                   # 仅可点击卡片 hover（项目卡 / 登录卡）；浅色为 soft 的加深版（深影更大，高光不变）；暗色高光略强、投影更深
  overlay: var(--shadow-overlay)             # 弹窗与浮层专用：浅色为定向深影 + 近距接触影、无左上高光（遮罩上会发光）；暗色同 lift
  inset: var(--shadow-inset)                 # 「凹陷 = 控件」：顶栏导航选中项、SegmentedTabs 轨道；浅色为反向内阴影（左上深 / 右下亮白），暗色为左上深黑内阴影 + 右下微亮内高光
  soft-sm: var(--shadow-soft-sm)             # 小尺寸凸起（SegmentedTabs 滑块、回到底部按钮）：浅色定向收紧不溢出轨道；暗色为轻投影 + 顶部微高光

motion:
  fast: 120ms
  base: 200ms
  slow: 300ms
  roll: 300ms                                  # 滚动换字（主按钮 hover，缩短到交互可读的时间）
  ease: var(--ease-spring)
  ease-editorial: var(--ease-editorial)         # expo-out：滚动换字 / 进度光带

components:
  page-header:
    component: PageHeader
    structure: "h1 左侧竖条 + description + actions 槽"
  admin-panels:
    component: AdminInvitesPanel / AdminMembersPanel / AdminUsagePanel
    usage: "管理页业务分区，Admin.tsx 只保留权限、页头与 tab 切换；服务器资源仍用 ServerResourcesPanel"
  credentials-panel:
    component: CredentialsPanel + CredentialCreateDialog
    usage: "个人中心模型 Key 列表 / 测试与两步添加弹窗；Settings.tsx 只保留分区与打开状态"
  project-detail-header:
    component: ProjectDetailHeader + useConversationActions
    usage: "项目详情头部操作与归档、会话 / Run 的 mutation；ProjectDetail.tsx 负责查询、URL 与三栏布局"
  button-primary:
    component: Button
    variant: default
    usage: "每页至多一个主操作"
  button-rolling:
    component: Button
    prop: rolling
    usage: "每页主操作（普通 button）悬停时文案上下滚动换字；asChild 链接与危险操作不用"
  button-secondary:
    component: Button
    variant: outline
  button-inline:
    component: Button
    variant: ghost
    size: xs
  button-danger:
    component: Button
    variant: destructive
    confirm: AlertDialog                     # 危险操作一律二次确认
  badge:
    component: Badge
    usage: "唯一权威映射见 lib/status.ts 与下方「状态语义」表"
  step-progress:
    component: StepProgress
    usage: "01/02/03 编号 + 细线轨的分步进度条；运行进度映射见 lib/status.ts 的 runProgress()"
  card:
    component: Card
    background: "{colors.surface.card}"
    shadow: "{shadows.soft}"
    border: none                             # 禁止给 Card 加 border
    hover: none                              # 静态卡片不加 hover；可点击卡片可用 shadow-lift
  input:
    component: Input
    focus: "border-ring + ring-[3px] ring-ring/40"
    height: h-9
  textarea:
    component: Textarea
    focus: "border-ring + ring-[3px] ring-ring/40"
  dropdown-menu:
    component: DropdownMenu (components/ui/dropdown-menu.tsx)
    content: "玻璃浮层 + rounded-xl，进出场由 Animate UI primitive 负责（与 Select 下拉一致）"
  alert:
    component: Alert
    default: "bg-muted/60 text-card-foreground（替代卡中卡式 bg-card 边框）"
    role: "默认 role=\"alert\"（连接 / 排队 / 压缩等状态提示）；静态说明块显式传 role=\"status\"，避免读屏打断式播报"
    note: "无调用点的 AlertTitle 已移除，只保留 Alert + AlertDescription"
  settings-section:
    component: SettingsSection
    usage: "平台设置项：标题 / 描述 / 状态摘要 + 可折叠内容；多开、按用户 localStorage 记忆、keepMounted 保留草稿；头部 action 独立于折叠触发器"
  empty-state:
    component: EmptyState
    fields: "title + description? + steps? + action?"
  error-state:
    component: ErrorState
    fields: "原因 + 重试按钮"
  reason-tip:
    component: ReasonTip
    usage: "禁用按钮必须包一层说明原因，不允许无解释的 disabled"
  dialog:
    component: Dialog
    usage: "非破坏性编辑（如编辑项目信息）用 Dialog；破坏性确认仍用 AlertDialog"
  project-members-dialog:
    component: ProjectMembersDialog
    usage: "项目成员弹窗：按姓名或邮箱片段模糊搜索（防抖 + 键盘候选），也可粘贴完整邮箱；可编辑 / 只读、改角色、移除；仅 owner / admin 可管理，其余成员只读查看"
  share-dialog:
    component: ShareDialog
    usage: "分享弹窗：版本 / 有效期 / 可选数字密码、创建后二维码、复制、撤销与按天访问统计；editor+ 可创建和撤销，viewer 只读查看"
  prompt-library-dialog:
    component: PromptLibraryDialog
    usage: "生成向导：单弹窗（sm:max-w-4xl）无 tab；左栏选起点（任务类型 + 项目模板），右栏结构化字段 + 实时预览，底栏「另存为项目模板」「填入创作区」；模板只填入创作区，不自动生成"
  session-dialog:
    component: SessionDialog
    usage: "会话弹窗：上下文占用、消息 / token / 费用、整理重点、手动整理与重置；操作期间轮询状态"
  usage-heatmap:
    component: UsageHeatmap
    usage: "个人中心每日 Token 热力图：默认近 3 个月（14 个周列）、可切「近一年」；--heat-0..4 按当前范围单日最高开方自适应 4 档；单格按钮悬停 / 聚焦 / 点按显示日期、Token 与估算费用，方向键移动"
  search-input:
    component: SearchInput
    usage: "列表页顶部搜索框；/ 聚焦、Esc 清空并失焦；值用 useUrlState 同步进 URL"
  run-stream:
    component: RunStream
    usage: "运行过程面板：SSE 实时 / 历史回放、断线重连与轮询降级、用时、可暂停的自动滚动"
  markdown:
    component: Markdown
    usage: "模型输出等长文本的 Markdown 渲染（react-markdown + remark-gfm，不解析原始 HTML）"
  material-uploader:
    component: MaterialUploader
    usage: "材料上传区：点击 / 拖拽多选、逐个排队上传与进度、失败重试；归档项目只读"
  skill-uploader:
    component: SkillUploader
    usage: "项目 / 平台技能上传区：点击 / 拖拽 SKILL.md（.md）或技能包（.zip），文件选择框只按扩展名 .md/.zip 过滤；默认另有「选择技能文件夹」按钮上传保留目录结构的文件夹（allowFolder=false 时隐藏）；客户端预校验路径 / 根 SKILL.md / 数量与大小，逐个排队与进度、失败重试；通过 endpoint / listQueryKey / scopeLabel 复用平台与项目两套入口；flush 去掉顶部分隔线，供独立弹窗使用"
  skill-upload-dialog:
    component: SkillUploadDialog
    usage: "技能上传弹窗：SkillUploader + Dialog 外壳（flush、allowFolder=false，只留一个上传区），由页面头部的「上传技能文件」图标按钮打开（平台技能页）；关闭即卸载，队列随之清空"
  goals-dialog:
    component: GoalsDialog
    usage: "目标驱动执行弹窗：由项目详情页头部的「目标」图标按钮打开（owner / editor）；创建目标（名称 / 描述 / 最大轮数，默认不限）、目标列表（状态 Badge、已用轮数、最近摘要、暂停 / 继续）；目标归属于当前选中会话，每轮推进 = 同一会话下的新 Run"
  skill-dialog:
    component: SkillDialog
    usage: "查看 / 编辑单个技能弹窗：打开时拉取完整 SKILL.md，等宽字体 Textarea + 字节计数；有附带文件时在下方展示清单（路径 + 大小，当前仅支持上传与查看清单）；editor+ 且未归档可编辑保存，viewer 与归档项目只读（标题「查看技能」、仅关闭按钮）"
  server-resources:
    component: ServerResourcesPanel
    usage: "管理页「服务器资源」Tab：CPU / 内存 / 磁盘 / 运行时间四张指标卡，5 秒自动刷新 + 立即刷新；进度条 ≥70% bg-warning、≥85% bg-destructive"
  query-toast:
    component: Toaster (sonner)
    entry: "apps/web/src/lib/query-client.ts QueryCache.onError"
---

# Code Phalanx DESIGN.md

> 交给设计 / 编码代理的界面契约。`AGENTS.md` 管「怎么建项目」，本文件管「界面长什么样」。规则与源码冲突时，以 `apps/web/src/index.css` 和 `apps/web/src/lib/status.ts` 为准，并回来修正本文件。

## Overview

Code Phalanx 是多人协作的 Agent 开发平台：团队围绕项目共享材料、提示词、技能与连续会话，共同构建和迭代应用、内部工具与交互原型。界面需要让每位协作者都能看懂项目进展、Agent 正在做什么、失败原因与下一步操作。

设计气质：暗夜里的安静工作台。默认进入即暗色：背景是接近 `--brand-ink` 的深靛蓝暗场，页面顶部只有一层极淡的品牌色氛围光；顶栏是半透明轻玻璃，内容区靠更大的留白与克制的浮雕卡片拉开层次。登录页是品牌时刻：靛蓝方阵背景、左品牌与单句主标语、右表单的分栏与右侧暗色卡片（沿用系统暗色 token）；系统内不把背景图或大面积光纹搬进工作区。浅色主题作为同源备选保留：同一靛蓝色相、浅灰底、白卡片定向双色浮雕，通过顶栏 `ThemeToggle` 切换。

**Key Characteristics:**

- **暗色默认、暗色优先**：新页面与组件先在暗色下成立，再检查浅色；禁止只适配其中一种主题或依赖白底假设。
- 主操作每页至多一个：`Button` 默认 variant；次操作 `outline`，行内操作 `ghost`。
- 卡片是**静态浮雕**：无描边、默认无 hover 浮动，靠 `--shadow-soft` 浮起（浅色下是定向双色阴影：右下深影 + 左上高光，像从同一块材料里凸出来；暗色下为抬亮的深靛蓝底 + 顶部极细高光 + 深投影）。唯一例外是整卡可点击的入口卡（项目卡片），hover 时可切到 `--shadow-lift`。
- 材质克制：**玻璃只用于顶栏、登录卡片与浮层**（Dialog / AlertDialog / Select / Tooltip / 下拉菜单（`DropdownMenu` / 原生 DropdownMenu）/ toast）；普通卡片保持实色浮雕，不做整体模糊。
- 嵌套块不套 Card：卡片 / 弹窗 / 面板内子块统一用实色 `rounded-lg bg-muted/60`（或 `bg-muted`）承托，不再用 `border` 框出小盒子；只有「外层托盘 / 可选卡片 / 虚线空态 / 调用提示」保留描边（见 Elevation & Depth）。
- 状态色是**唯一权威映射**：同一状态全站同一 Badge variant，映射集中在 `apps/web/src/lib/status.ts`。
- 文案全部简体中文，面向非技术用户：说「正在生成页面」而不是内部事件名；错误给出可读原因与建议。
- 所有颜色、阴影、氛围光走 CSS 变量，`:root` 与 `.dark` 完整覆盖；禁止平行色板与硬编码调色板（含文件类型图标等小面积着色：一律映射语义 token）。

## Colors

### Brand & Accent

- `--primary` 靛蓝（hue 262）：主操作按钮、当前标记、品牌图标、`PageHeader` 左侧竖条、焦点环、用量条形图；暗色下提亮，浅色下沉稳。
- 用量热力图色阶 `--heat-0` … `--heat-4`：`--heat-0` 为无消耗格的中性底，1–4 档沿 `--primary` 靛蓝色相由浅到深；只表达相对强度，不映射固定数值阈值。`UsageHeatmap` 按当前范围本人单日最高值开方分 4 档，切换范围即重算。
- `--secondary`：中性填充底（secondary 按钮、文件选择按钮、弱标签；浅色 L .935 与 `--muted`（L .93）同亮度并略偏靛蓝，比页面底 L .955 深，在白卡片与页面底上都可辨；暗色下比卡片略亮）；`--accent`：ghost hover、选中行与导航选中态底色（浅色下比 `--background` 低约 0.04 明度并带靛蓝色相，页面底变动时要跟着调；暗色下为略亮的靛紫灰）。
- 主色不做大面积背景。仅有的两处品牌色氛围：`AuthShell` 登录 / 注册页的全屏品牌背景（恒定 `--brand-ink` 叠 `assets/auth-bg.jpg` 靛蓝方阵光纹，已压暗一档避免比工作区更艳）；系统内 `Layout` 根节点 `.app-shell` 顶部极淡的径向品牌氛围光（`--ambient-1` / `--ambient-2`，不干扰阅读）。

### Surface

| Token | 用途 |
| --- | --- |
| `--background` | 页面底（暗色为 L .205 的深靛蓝暗场，明度低于 `--card`；不要再压回接近纯黑的 L .145，否则整体过暗、浮雕与凹陷都失去层次；浅色为 L .955 的浅灰，比白卡片低一档，让卡片的左上高光可见——不要再调回接近纯白，否则浅色浮雕失效） |
| `--card` | 卡片底（浮雕主体，比背景抬升一档；暗色 L .26） |
| `--popover` | 浮层底：下拉、Dialog、AlertDialog、Tooltip、toast（暗色下再抬升一档，L .29，可叠玻璃） |
| `--muted` | 弱化区块底（代码块、进度条轨道、嵌套块；浅色 L .93 比页面底与白卡片都深，暗色 L .305 比卡片 L .26 略亮、作为嵌套底与轨道抬升一档） |
| `--secondary` | 中性填充底（secondary 按钮 / 弱标签；浅色 L .935 与 `--muted` 同亮度、略偏靛蓝，暗色 L .31 与 `--muted` 同一抬升层并略偏靛蓝） |

暗色面层级固定为 `background < card < popover`，全部带同一靛蓝色相；不要在页面里写死深浅色值。浮层玻璃统一用 `bg-popover/95`（暗色 `dark:bg-popover/85`）+ `backdrop-blur-xl`。

- 浅色 `--muted` 为 L .93、`--secondary` 为 L .935：两者都比页面底（L .955）与白卡片深，`bg-muted/60` 嵌套块、页面底 / 工作台托盘上的凹槽与 secondary Badge / 按钮都能读出来（旧 `--muted` .965 比页面底还亮、旧 `--secondary` .96 与页面底几乎相同，都会在页面底上消失），不要调回接近白的浅灰。浅色 `--border` 为 L .90（比历史值 .93 更深一档）：白卡片上 `/70` 分隔线仍可辨认；`--input` 保留 L .93，比 `--border` 轻一档，输入框边框不应成为屏幕上最重的线。也不要在白底上依赖 `--muted` 的 `/20–/40` 低浓度填充（会看不见）；嵌套块、输入底等浅色填充至少 `bg-muted/60`，代码块 / pre 一律实色 `bg-muted`。
- 暗色沿用同一套「抬升」层级（`--background` .205 < `--card` .26 < `--popover` .29 < `--muted` .305 < `--secondary` .31 < `--accent` .345），整体从原先接近纯黑的 .145 抬到深靛蓝（与 `--brand-ink` 同档），相邻层差保持与旧版一致：嵌套块与 secondary 在卡片 / 页面底上都比底色亮，不要压暗，也不要再把背景降回 .15 附近。暗色分隔线 `--border` 为 10% 白、`--input` 为 8% 白，**输入框仍比 `--border` 轻一档**（旧值 15% 比卡片 / 面板分隔线还重，会变成屏幕上最重的线）；输入 / Select / Checkbox 的暗色填充统一 `bg-input/60`（约 4.8% 白，hover `bg-input/90` 约 7.2%），outline 按钮边框用 `dark:border-border/70`，不要把 `--input` 调回高于 `--border`。

### Text

- `--foreground` 主文本；`--muted-foreground` 辅助 / 元信息。
- 成功结果不要用绿色小字（对比度不足）：用 `text-foreground` + `text-success` 图标（如 Settings 测试结果）；失败 / 错误文案用 `text-destructive`。

### Semantic

| 语义 | Badge variant | 用途 |
| --- | --- | --- |
| 成功 / 完成 / 有效 / 正常 | `success` | succeeded、ready、有效邀请、正常账号 |
| 警告 / 风险 / 已脱敏 | `warning` | 过期邀请、DLP 脱敏提示 |
| 进行中 / 信息 | `info` | queued 前置阶段、running、publishing、converting、管理员 / admin 角色 |
| 失败 / 拒绝 | `destructive` | failed、timed_out、aborted、解析失败、已撤销 |
| 中性 / 结束 | `secondary` | settled、已使用、可编辑角色、成员角色、已禁用 |
| 弱化 / 取消 / 归档 | `outline` | canceled、已归档、只读角色 |
| 当前 / 默认标记 | `default` | 当前版本、默认 Key、所有者角色 |

规则：**同一状态全站同 variant**。新状态先改 `lib/status.ts` 与本表，再写页面。普通背景上的警告文字 / 图标用 `text-warning-strong`（`--warning` 只作 warning Badge 底色）；成功 / 警告 / 信息 / 破坏性 Badge 与对应按钮统一用 `*-foreground` 配对：浅色为深底白字（白字满足 AA），暗色为亮底深字（`--destructive-foreground` 在 `.dark` 也是深红；不要再给暗色 destructive 叠 `/60` 透明度配白字，否则与其它语义色不一致，`hover:bg-destructive/90` 也会被 `dark:bg-destructive/60` 覆盖而失效）。

### 状态语义权威表（`apps/web/src/lib/status.ts`）

- 运行（`runStatusMeta`）：`queued` secondary 排队中；`preparing` info 准备中；`running` info 生成中；`publishing` info 正在发布；`succeeded` success 已完成；`failed` destructive 失败；`canceled` outline 已取消；`timed_out` destructive 超时；`aborted` destructive 已中止；`settled` secondary 生成结束。
- 运行进度（`RUN_STEPS` / `runProgress` / `runStatusStep`）：`preparing` 停在第 1 步「准备」；`running` / `settled` 在第 2 步「生成」；`publishing` 在第 3 步「发布」；`succeeded` 三步全亮；`failed` / `timed_out` 在已到达的最远步骤标红；`canceled` 停在已到达步骤且不标红。
- 材料（`materialStatusMeta`）：`pending` / `converting` info 解析中；`ready` success 已解析；`failed` destructive 解析失败。
- 邀请（`inviteState`）：`active` success 有效；`used` secondary 已使用；`expired` warning 已过期；`revoked` destructive 已撤销。
- 项目角色（`projectRoleMeta`）：`owner` default 所有者；`editor` secondary 可编辑；`viewer` outline 只读；`admin` info 管理员。
- 成员：角色 `admin` info 管理员 / `member` secondary 成员；状态 `active` success 正常 / `disabled` secondary 已禁用。

## Typography

- 字体：`Inter Variable`（`@fontsource-variable/inter`，英文与数字）+ 中文回落苹方 / 思源黑体；全局等宽数字 `tnum`，表格、指标、时间一律 `tabular-nums`。
- 页面标题 `text-2xl font-semibold` 仅经 `PageHeader`；卡片标题 `CardTitle className="text-base"`；正文 `text-sm`；辅助 `text-xs text-muted-foreground`；指标数字 `text-2xl font-semibold tabular-nums`。
- 不引入第四档字号；层级靠字重与颜色，不靠加字号或 `letter-spacing`。禁止 `text-[10px]` 与正文用途的 `text-[11px]`（浅色下过小且发灰）：统一用 `text-xs`；只有 `font-mono` 的代码 / pre / 路径摘要可保留 `text-[11px]`。

## Layout

```tsx
<div className="space-y-6">
  <PageHeader title="…" description="…" actions={…} />
  {/* 内容 */}
</div>
```

- 页面外壳（顶栏 + `max-w-7xl` + 页边距 + 顶部氛围光）由 `App.tsx` 的 `Layout` 统一提供，页面不再自己设宽或铺背景。
- **导航信息架构**：一级菜单只放「项目 / 技能 / 管理（admin）」，个人功能收进右侧头像「个人中心」（点击头像直接进入 `/account`，不做下拉菜单）；管理下用 `AdminLayout` 的 `SegmentedTabs` 分「成员与邀请 / 监控 / 平台设置」。个人中心 `/account` 内分「个人资料 / 模型与 Key / 个人记忆 / 账号与安全」，旧 `/settings` 保留 query 重定向；管理旧 `/admin` 重定向 `/admin/members`。项目详情页头部操作含「目标」（`Target` 图标，owner / editor 可见）：创建目标、查看状态、暂停 / 继续；目标归属于当前选中会话。
- **顶栏**：`h-16` 粘性轻玻璃（`bg-background/70` + `backdrop-blur-xl` + `backdrop-saturate-150`）配极细底边；内宽 `max-w-7xl`，左右 `px-4 sm:px-6 lg:px-8`。左侧品牌标，中间导航为圆角按钮（`rounded-md`；选中态 `bg-accent text-foreground shadow-(--shadow-inset)`：凹陷，与凸起卡片形成反差；非选中 `text-muted-foreground hover:bg-accent/60 hover:text-foreground`，不用下划线），右侧活跃任务 / **天气** / 用户入口（仅头像链到 `/account`，不显示昵称与邮箱，链接带 `aria-label="个人中心"`）/ 主题切换；顶栏不再单独放「退出」按钮，退出登录收进个人中心「账号与安全」。
- **顶栏天气**（`WeatherIndicator`，位于活跃任务与头像之间）：数据来自和风天气，由管理员在平台设置「天气服务」开启、成员在个人中心「个人资料」选定城市后才出现；未开启 / 未设城市 / 请求失败一律整块不渲染，不显示错误态或占位骨架。触发器是 `rounded-md px-2 py-1 text-sm font-medium text-muted-foreground hover:bg-accent/70` 的按钮（24px 托板 + `py-1` 与活跃任务指示器同为 32px 高），内容为 `WeatherDecor` 天气图标 + `tabular-nums` 温度（`6°`）+ 现象文案（如「少云」）；`sm` 以下只留天气图标与温度，城市名只出现在展开详情里。按钮带 `aria-expanded` 与含城市 / 温度 / 现象的 `aria-label`，天气图标本身 `alt=""` + `aria-hidden`，语义由文字承载。展开详情沿用 `ActiveRunsIndicator` 的玻璃浮层配方（`w-80`、`rounded-xl`、`shadow-(--shadow-overlay)`、`spring.pop` / `transition.dismiss`、`transformOrigin: top right`、外部 `mousedown` 关闭、关闭时 `inert`）；**移动端（`sm` 以下）浮层改用 `fixed inset-x-4 top-18`（视口宽减两侧边距、紧贴顶栏下方），`sm` 及以上才恢复 `absolute right-0 w-80`**——因为天气触发器右侧还有头像与主题切换，`right-0` 锚定它会让 320px 浮层在窄屏左侧溢出视口（顶栏的 `backdrop-blur` 恰好成为 fixed 的包含块，header 满宽且 sticky 置顶，故 fixed 坐标等同视口坐标）。：城市与观测时间、体感 / 湿度 / 风 / 降水 / 紫外线、未来 3 天（每天小天气图标 + 现象 + 高低温）、有预警时置顶 `bg-warning/10` 提示块；浮层不展示「和风天气」署名或接口返回的 `metadata.attributions` 原文（接口仍保留该字段，前端不渲染）。详情内不放「修改城市」入口，改城市统一去个人中心。
- **内容区**：`max-w-7xl`，`px-4 py-8 sm:px-6 sm:py-10 lg:px-8 lg:py-12`；页面纵向节奏大区块 `space-y-6`，卡片内部子块 `space-y-3`。
- **页面背景**：`Layout` 根节点 `.app-shell` 在 `--background` 上叠两团极淡的顶部径向氛围光（靛蓝 + 靛紫，`background-repeat: no-repeat`），不使用图片；暗色下才明显，浅色下几乎不可见。
- 双栏内容用 `grid items-start gap-4 lg:grid-cols-2`（如 ProjectDetail 的材料 / 当前版本、版本历史 / 运行记录）。
- 间距只用 Tailwind 刻度，不写任意值。

## Elevation & Depth

- **浮雕卡片**：`Card` 无显式描边，默认挂 `--shadow-soft`、不挂 hover。浅色下 `--shadow-soft` 是定向双色阴影（右下深影由 `--foreground` 经 `color-mix` 派生 + 左上低不透明度、小偏移的白色高光），配合 L .955 的页面底形成新拟态（neumorphism）的凸起感；高光只能是「倒角」不能是「受光面」——卡片比背景白，高光太亮会像从卡片里渗出来的光、把左上边缘吃掉。暗色下是「顶部 1px 高光 + 极细内缘 + 深色环境投影」，配合抬亮后的深靛蓝底让卡片浮起。深色底上不做左上白光（会读成发光）。
- **凸起 = 内容，凹陷 = 控件**：顶栏导航选中项挂 `--shadow-inset`（左上内阴影深、右下内阴影亮，方向与卡片相反），和卡片形成「按下去」的反差；浅色与暗色都使用反向内阴影，暗色为左上深黑内阴影 + 右下微亮内高光，不再归零。不要给 `Card` 或其他内容块用 inset。
- **`SegmentedTabs` 是凹陷轨道 + 凸起滑块**：轨道 `bg-muted` + `shadow-(--shadow-inset)`，滑块 `bg-card` + `shadow-(--shadow-soft-sm)`（定向但收紧的小阴影，不溢出轨道；暗色滑块仍为 `bg-accent` + 轻投影与顶部微高光，在凹陷轨道上仍读成凸起）。滑块不要做成凹陷——它在移动，凹陷会读成「被按下去」。
- `--shadow-lift` 只用于真正可点击的整卡链接（`Projects` 项目卡，且必须同时给可见的 `focus-visible` 环）与登录卡；Dialog / AlertDialog / Select / Tooltip / 下拉 / 热力图详情浮层一律用 `--shadow-overlay`——浅色下它只有定向深影、没有左上高光，避免在黑色遮罩上出现白边；浮层统一 `rounded-xl`（Tooltip 例外，见 Shapes：用 `rounded-md` 避免胶囊化）。
- 新组件一律 `shadow-(--shadow-soft)`（浮层用 `shadow-(--shadow-overlay)`）；**禁止自写 shadow 值、禁止给 Card 加 border**。
- **工作台结构（ProjectDetail）**：`ResizableWorkbench` 外层托盘是工作区唯一保留描边的大容器（`rounded-xl border border-border/70 bg-background`，移动端分区同款）；中间列两张面板——运行过程与 Composer——按「内容是浮雕」规则做成无描边 `rounded-xl bg-card shadow-(--shadow-soft)`；空占位用虚线 `rounded-xl border border-dashed border-border/70 bg-muted/40` 且不挂卡片阴影；Composer 聚焦时容器触发 `ring-[3px] ring-ring/40`。左栏会话列表与右栏预览面板作为托盘分区，沿用 `border-b border-border/70` 分隔，不再给每栏各自再套 Card 或叠圆角描边。其余弹窗 / 面板内的信息子块一律按「嵌套块 = `rounded-lg bg-muted/60`」处理，不再用细边框小盒；可点击的选择卡（任务类型、模板、仓库候选）保留 `border-border/70 hover:bg-accent`，选中 `border-primary/60 bg-primary/10`，调用提示（callout / 成功 / 新建提示）保留 `border-primary/30 bg-primary/5`；虚线框只用于空态 / 拖拽上传区。
- 玻璃材质（`bg-popover/95 dark:bg-popover/85` + `backdrop-blur-xl` + `border-border/80` + `shadow-(--shadow-overlay)`）只用于：Dialog、AlertDialog、Select / Tooltip / `DropdownMenu` 内容、`ActiveRunsIndicator` 下拉、`WeatherIndicator` 天气详情浮层、热力图详情浮层与顶栏；普通卡片与页面区块不使用 `backdrop-filter`。
- 遮罩：Dialog / AlertDialog 使用 `bg-black/50 dark:bg-black/65` + `backdrop-blur-xs`，暗色下比浅色略深以压住背景氛围光。

## Shapes

| Token | 用途 |
| --- | --- |
| `--radius`（0.875rem） | 卡片 / 弹层（`rounded-xl`）；`DropdownMenu` / 热力图浮层与 Dialog / Select 同用 `rounded-xl`；`Tooltip` 例外用 `rounded-md`（约 30px 高时 `rounded-xl`（14px）接近胶囊） |
| `rounded-lg` | 嵌套块（`bg-muted/60`）、列表行、代码块 / pre / Diff、选择卡、上传队列项、表单内子面板 |
| `--radius-md` | 控件：按钮、输入框、Textarea、Select 触发器、Composer 内联工具按钮 / 模型 Select / 开始生成、步骤切换 tab；**不使用胶囊形 `rounded-full`** |
| `rounded-full` | 仅 Badge、进度条（含 `.bar-fill` 轨道条）、头像位、开关滑块 |

## Motion

- 交互动效统一用 `@animate-ui/react` + `motion`：Radix 浮层与 `Checkbox` 经 `@animate-ui/react/primitives/radix-ui` 替换 import（保持原 props / data-slot），按钮按压用 `spring.press`，菜单用 `transition.menu`（220ms），折叠用 `transition.disclosure`（350ms），选中高亮用 `spring.selection`，文本 / 状态切换用 `transition.swap`（150ms + 2px 轻模糊），勾选 / 取消用 `transition.check` / `transition.uncheck`（300ms 描边画入 / 画出勾号）；不要自写一套平行动效参数。
- 时长 token：`--motion-fast` 120ms / `--motion-base` 200ms / `--motion-slow` 300ms；展示型动效（滚动换字 300ms、进度光带 1.6s）另用 `--ease-editorial`（expo-out）；列表错峰、弹层与标签滑块统一用 `--ease-spring`（`ease-spring`）。
- 展示型动效只做 hover / 状态增强：不得成为触发操作的唯一途径，也不能延迟状态反馈。所有新增入场 / 位移动画只在 `@media (prefers-reduced-motion: no-preference)` 下挂类，base 样式即最终可见态。
- 页面与列表入场：路由切换时 `App.tsx` 给 `Outlet` 包 `key={location.pathname}` 的 `.page-enter` 并回到页顶；卡片网格 / 列表用 `.stagger-list`（子项按 nth-child 错峰 40ms 起，最多 320ms），新出现的单块（告警、思考、正文、错误、运行过程卡、预览切换）用 `.rise-in` / `.tab-panel`。项目卡 hover 用 `transition-[translate,box-shadow] duration-300 ease-spring`，只在 `@media (hover:hover) and (pointer:fine)` 下 `-translate-y-1` 并换 `shadow-(--shadow-lift)`。
- 路由级懒加载：`Admin` / `AdminSettings` / `Settings` / `ProjectDetail` / `PlatformSkills` 使用 `React.lazy`，`Layout` 的 `Suspense` 统一显示 `RouteLoading`；登录 / 注册与项目列表保持静态导入，不让首屏承担这些页面的代码。
- 分段切换统一用 `components/ui/segmented-tabs.tsx` 的 `SegmentedTabs`（项目筛选、历史类型、管理页分区）：凹陷轨道 + 选中滑块用同一个 `motion.span layoutId` 在选项间滑动（`ReducedMotionConfig` 下直接落位），选项是 `button aria-pressed`；不要再用多个 `Button` 手工拼 tab，也不要回到手写 ResizeObserver 滑块。
- 折叠面板统一用 `components/ui/animated-disclosure.tsx` 的 `AnimatedDisclosure`：高度 0 ↔ auto + 淡入 + 2px 轻模糊，退出同样播放；reduced-motion 下不移动高度，退出期间 `inert` 防止焦点落入不可见内容。触发按钮保持 `aria-expanded` + `aria-controls`，右侧用单个 `ChevronDown` 旋转 `rotate-180`，不要按状态切换 `ChevronUp/Down`。
- 弹层 / 弹窗：`Dialog` / `AlertDialog` / `Select` / `DropdownMenu` / `Tooltip` 的 Radix 组件已换成 Animate UI primitives，遮罩保持 `bg-black/50 dark:bg-black/65 backdrop-blur-xs`，内容为玻璃浮层（`rounded-xl border-border/80 bg-popover/95 backdrop-blur-xl shadow-(--shadow-overlay) dark:bg-popover/85`）；`tw-animate-css` 已移除，不要再引入 zoom / fade 入场类，进出场由 primitive 负责。`ActiveRunsIndicator` 的手写下拉用 `AnimatePresence` + `spring.pop` / `transition.dismiss`。各浮层沿用同一玻璃配方，`.popover-enter` 已删除。唯一例外是 `UsageHeatmap` 的日期浮层：它是指针跟踪的图表 hover（数百个格子共用一个 `fixed` 层，随滚动 / 缩放重定位），刻意不走 Radix `Tooltip`——同一玻璃配方、即时出现、不加入场动画。`Skeleton` 用 `.skeleton-shimmer` 扫光而非 `animate-pulse`（暗色扫光高光用 `--foreground` 低透明度）；步骤进度的完成 / 失败段在裁剪轨道内用 `spring.number` 滑入，日用量条与资源条用 `.bar-fill` 平滑增长与变色；主题切换图标用 `.theme-icon-in` 旋转淡入。
- 滚动换字只用 `motion-safe:` 前缀，`prefers-reduced-motion` 下保持静止；进行中的进度光带在 reduced-motion 下改用静态半宽段。按钮 pending / 成功 / 失败文案统一用 `TextSwap` / `PendingLabel`（原地淡入淡出 + 轻模糊，不缩放文字）；复制成功用 `useCopyFeedback` 做约 2 秒反馈并保留 toast。
- 登录 / 注册页的入场与氛围动效（背景漂移、指针视差与前后层次、卡片入场）定义在 `index.css` 的 `.auth-*`：base 样式即最终可见态，只做展示、不延迟表单交互；`prefers-reduced-motion` 下归零延迟并停在终态（卡片不位移）。
- 品牌 GIF 装饰全部是自绘像素风素材，放 `apps/web/src/assets/decor-*.gif`（`decor-phalanx` 品牌方块、`decor-preview` 像素浏览器建站、`decor-march` 行进方块），不引入外部图片或动图库；天气图标单独使用 Meteocons（MIT，见 `WeatherDecor`）。统一经 `components/decor.tsx` 的 `EmptyDecor` / `MarchDecor` / `WeatherDecor` 使用：
  - `EmptyDecor` 用于 `EmptyState`（默认 `variant="phalanx"`，预览空态传 `decor="preview"`，表格内 `TableEmptyRow` 传 `decor="none"` 保持紧凑，版本与运行列表的「暂无运行 / 暂无版本」、`/skills` 平台技能空态与生成向导左栏的项目模板空态也传 `decor="none"` 或改用紧凑文字空态，避免与右侧预览空态及顶栏品牌标识重复 GIF）：透明底 GIF 放在 `.decor-plate` 浅靛蓝托板上（暗色有单独底色），加 `.decor-float` 轻微浮动。
  - `MarchDecor`（原生 48×12、`h-3`、`image-rendering: pixelated`）只用于「进行中」指示：`RunStream` 活跃状态行、顶栏 `ActiveRunsIndicator`（替代旋转 `Loader2`）与登录 / 注册页底部；不要放到标题、按钮文字旁或静态卡片里。
  - `WeatherDecor`（`kind` 取 `clear` / `partly` / `cloudy` / `overcast` / `rain` / `heavy-rain` / `thunder` / `snow` / `sleet` / `fog` / `haze` / `dust` / `hot` / `cold` / `unknown`）只用于顶栏天气与天气详情浮层；图标使用 Meteocons（Bas Milius，MIT）`fill` 风格动画 SVG（SMIL，经 `<img>` 加载），固定 15 张映射：`clear → clear-day`、`partly → partly-cloudy-day`、`cloudy → cloudy`、`overcast → overcast`、`rain → rain`、`heavy-rain → extreme-rain`、`thunder → thunderstorms`、`snow → snow`、`sleet → sleet`、`fog → fog`、`haze → haze`、`dust → dust`、`hot → sun-hot`、`cold → thermometer-colder`、`unknown → not-available`。素材按使用清单随仓库固定在 `apps/web/src/assets/meteocons/fill/`（动画版）与 `fill-static/`（静态降级版），同目录保留上游 `LICENSE`（MIT 要求随分发保留版权与许可声明），不引入 Lottie 运行时、其他图标库、和风官方图标或 emoji。图标放在 `size-6 rounded-md bg-primary/10` 的浅靛蓝托板上（`size-5` 图标居中）：Meteocons 的白色云朵在浅色底上直接显示几乎不可见，托板同时覆盖暗色与浅色主题。和风 v1 接口不返回 `icon` 字段、快照也无昼夜标记，统一用日间变体；现象代码 → `kind` 的映射只在 `@phalanx/shared` 的 `weatherKind()`，新增 / 变更代码必须落到兜底 `unknown` 而不是报错。reduced-motion 下经 `<picture>` 的 `<source media="(prefers-reduced-motion: reduce)">` 切到 `fill-static/` 静态 SVG，不播放动画；图标 `alt=""` + `aria-hidden`，语义由相邻文字承载。
  - reduced-motion 下 `.decor-gif` 隐藏、`.decor-static` 显示静态替代（`EmptyDecor` 用 `BrandMark`，`MarchDecor` 用四个渐淡方块）；`WeatherDecor` 不挂这两类，改用 `<picture>` 切到 Meteocons 静态 SVG。GIF 均为 `alt=""` + `aria-hidden`，不承载语义。

## Components

### Icons

- 默认不用图标：只在必须靠图形区分的地方使用图标。带文字的按钮、顶栏导航、卡片 / 弹窗标题、面板标题行（如「运行过程」「会话」「预览」）、筛选 tab、Badge、输入框前缀、拖拽上传提示、空态占位（虚线空态内的 `MessageSquare` 等）一律不配装饰图标。
- 允许使用图标的情形：
  - 纯图标按钮（没有可见文字，必须同时有 `aria-label`；悬停 Tooltip 说明功能）：主题切换、搜索清除、上传队列移除、移除成员、关闭运行过程、Dialog 关闭、预览栏关闭 / 下载、会话列表定位与更多、项目详情页头部操作（会话 / 分享 / 成员 / 项目技能 / 项目记忆 / 编辑 / 归档 / 恢复 / 更多）、平台技能页头部（上传技能文件 `FileUp` / 从仓库安装 `FolderGit2`）；
  - 状态与警示：`ErrorState` / `ErrorBoundary` 的错误图标、上传队列与 Settings 测试结果的 `CircleCheck` / `CircleX`、`RunStream` 的错误警示与最终回复 `CircleCheck`、即将删除的 `FilePenLine` 警示、调用参数 / 思考 / 工具卡中的 `Brain` 等**位于折叠面板触发器左侧的轻量图标只作状态指示**（`ThinkingBlock` 的 `Brain`、工具卡的 `ToolIcon`、`Alert` 内状态图标、`TriangleAlert` 等）；普通文本按钮（材料、模板、开始生成、新建会话、修改需求、取消运行、新窗口、源码、分支创作、回到底部）不加图标；
  - 进行中：提交类按钮 pending 时用 `Loader2` + `animate-spin`（文案同步改「…中」）；顶栏活跃任务、`RunStream` 状态行与登录页底部改用 `MarchDecor` 像素 GIF 指示；
  - 展开 / 收起方向：单个 `ChevronDown` 旋转（折叠面板、`RunStream` 思考过程、Radix `Select` 默认箭头、文件树文件夹 / 运行文件分组）、`ChevronRight` 仅在折叠态指向时使用；不要按状态切换 `ChevronUp/Down`；
  - 项目卡片标识：卡片左侧默认项目图标 `FolderKanban`（`size-9` 圆角 `bg-primary/10 text-primary`，暂不支持自定义）与右上角参与人数 `Users` 图标（仅用于项目卡片，均 `aria-hidden="true"`，不用于其他卡片标题或装饰）；
  - 品牌标识 `BrandMark` / `BrandBadge`（登录 / 注册页品牌锁存复用顶栏 `BrandBadge`，深浅色统一走 `--primary` 底色）。
- 图标库统一用 `lucide-react`，不引入第二套图标库，不用 emoji 或字符（`→`、`✓`）冒充图标。
- 图标尺寸：按钮内图标由 `Button` 的 `[&_svg]` 规则自动取 16px（`xs` / `icon-xs` 取 12px），按钮外的状态图标用 `size-3.5` / `size-4`，不手写任意值。
- 装饰性与状态图标一律 `aria-hidden="true"`；纯图标按钮必须保留 `aria-label`。
- 状态类图标用语义色（`text-success` / `text-destructive` / `text-warning-strong` / `text-muted-foreground`），不用主色堆装饰；文件树等类型着色走语义 token（代码 `text-primary`、Markdown `text-success`、配置 / JSON `text-warning-strong`、媒体 / 二进制 `text-muted-foreground`），不写死 Tailwind 调色板。

### Buttons

- 主操作：`<Button>`（每个页面 / 表单至多一个，如保存 Key、新建项目、开始生成）；加 `rolling` 后 hover 时文案上下滚动换字（仅普通 button，`asChild` 链接忽略；Composer 的「开始生成」也加 rolling，禁用 / pending 态同样保留结构）。
- 次操作：`variant="outline" size="xs|sm"`（测试连接、打开预览、复制）。
- 行内操作：`variant="ghost" size="xs"`；危险行内操作只有两种公式：
  - 普通删除 / 移除（需二次确认）：默认 `text-muted-foreground hover:bg-destructive/10 hover:text-destructive`，必须走 `AlertDialog` 且确认按钮 `variant="destructive"`；
  - 立即警示（取消正在运行的任务、撤销分享、移除 Key 等常红项）：`text-destructive hover:bg-destructive/10 hover:text-destructive`，同样必须走 `AlertDialog`（取消运行可例外直接触发）。
- 项目详情页头部操作统一为纯图标按钮（`variant="outline" size="icon-sm"` + `Tooltip` + `aria-label`），不再混用带文字按钮与纯图标按钮：`xl` 以上展示会话（`MessageSquare`，Tooltip 附带上下文占比）、分享（`Share2`）、成员（`Users`）、项目技能（`LibraryBig`）、项目记忆（`Brain`）、编辑（`Pencil`）、归档（`Archive`）/ 恢复（`ArchiveRestore`）；`xl` 以下把会话 / 分享 / 成员 / 项目技能 / 项目记忆收进带 Tooltip 的「更多」（`MoreHorizontal`）下拉，编辑与归档 / 恢复保持纯图标。项目页内其它文本按钮（修改需求、取消运行）不再带图标，取消 / 保存等 pending 时仅保留旋转 `Loader2`。
- 表单内非提交按钮必须写 `type="button"`。
- 禁用态若原因不明显，必须用 `<ReasonTip reason="…">` 包住。

### Cards & Containers

- 一律用 `Card` 组合（`CardHeader / CardTitle / CardContent`，标题旁操作走 `CardAction`）；区块标题 `CardTitle className="text-base"`。
- 卡片 / 弹窗 / 面板内的子块（附件清单、统计条、提示框、表单子区、技能附带文件、记忆条目、提醒条等）统一 `rounded-lg bg-muted/60`（需要更沉的用 `bg-muted`）无边框承托，不再用 `border border-border/70` 小盒，也不套 Card；只保留 `border-t border-border/70` 作为同容器内的大分区线（如弹窗底栏、面板分栏、设置分组）。
- 列表行两种写法：可交互 / 可切换行用 `-mx-2 space-y-1` 容器 + 行 `rounded-lg px-2 py-2.5 hover:bg-muted/50`（当前查看的行 `bg-accent/60`，如运行记录、会话、文件树、技能 / 模板列表）；纯静态分组用 `divide-y divide-border/70`。指标小卡用 `<Card className="gap-0 py-4">`。
- 分隔线统一 `border-border/70`（或 `divide-border/70`），不再出现 `/60` 与 `/70` 混用；选中 / 拖拽态的边框高亮用 `border-primary/60 bg-primary/10`，提示卡用 `border-primary/30 bg-primary/5`。

### Inputs & Forms

- 文本 `Input`，多行 `Textarea`，标签用 `Label htmlFor` + `id`；搜索性 / 快捷输入无可见标签时用 `aria-label`。`Input`、`Textarea` 与 `Select` 触发器聚焦公式统一为 `border-ring + ring-[3px] ring-ring/40`，无外发光（历史外发光已移除，无对应 token）；不要只保留单一 `ring/50` 而与 `Input` 分叉。
- 列表页搜索统一用 `SearchInput`（`/` 聚焦、`Esc` 清空并失焦）；搜索词与筛选状态用 `hooks/use-url-state.ts` 的 `useUrlState` 写进 URL（`replace: true`），刷新 / 前进后退可还原。工作台会话列表的搜索也复用 `SearchInput`（紧凑宽 `className="w-full"`），不要手写带前缀图标的 `Input`。
- 会话列表默认 `limit=50`，底部「加载更多会话」继续扩大窗口；搜索走服务端 `?q=`。每个会话只带最近 20 次 Run，并显示 `runCount` / `hasMoreRuns`；深链通过 `includeConversation` / `includeRun` 补带选中项，不因分页或最近 20 条限制而丢失。
- 文件源码预览用 `CodeBlock` + `prism-react-renderer`：按后缀映射 Prism 内置语言（TS / TSX / JS / JSON / CSS / HTML / Markdown / Python / SQL / YAML 等），显示行号、保留缩进与空行、长行横向滚动；暗色 / 浅色跟随 next-themes。组件经 React.lazy 独立 chunk 加载；超过 200k 字符 / 5000 行或未识别格式回退普通等宽 pre。只读高亮不使用 HTML 注入，不改变下载、复制和 Diff 的原文。代码 / pre / Diff 容器统一 `rounded-lg bg-muted p-3 font-mono text-[11px]`（行内 code 为 `rounded bg-muted`）；不再用 `bg-muted/40` 或 `bg-zinc-950` 硬编码深色终端底——工具卡里的 bash 命令块同样走 `rounded-lg bg-muted` + `text-foreground`，提示符 `$` 用 `text-muted-foreground`。Diff 新增行用 `bg-success/15` 配 `text-foreground` 与绿色 `+` 标记（不用绿色小字），删除行 `bg-destructive/10 text-destructive` + 红色 `-` 标记。
- 文件上传区用虚线 `border-dashed border-border/70` 的 `<label>` 包隐藏 `<input type="file" multiple>`，支持点击与拖拽；hover `hover:bg-muted/50`，拖拽悬停 `border-primary/60 bg-primary/10`；上传队列逐项展示状态图标、进度条、失败原因与「重试 / 移除」，成功后短暂停留自动消失。项目技能上传（`SkillUploader`）复用同款虚线区，支持 `.md`（单个 SKILL.md）、`.zip`（技能包，可带唯一一层顶层目录）多选与拖拽（`accept=".md,.zip,text/markdown,application/zip"`），以及下方独立的「选择技能文件夹」按钮（隐藏 `webkitdirectory` 文件输入，保留相对路径，按规范化路径顺序以 `files` + `paths` 上传）：客户端复用 `@phalanx/shared/skills` 的 `normalizeSkillBundle` 预校验根 SKILL.md / 路径 / 文件数量 / 单文件与总大小（SKILL.md ≤ 64KB、单个附带文件 ≤ 2MB、技能总计 ≤ 5MB、最多 50 个文件含 SKILL.md、zip ≤ 6MB），说明文案写明格式与限制，成功项显示「已上传，下一次生成生效」；拖拽落在本区时阻止冒泡（拖拽仅处理文件，选整个文件夹用按钮）。
- 添加模型 Key 的 Dialog 固定两步：顶部 Badge「1. 供应商与 Key → 2. 选择模型」。第一步只显示供应商、自定义端点字段与 API Key，主按钮「获取模型列表」；此时 Key 尚未保存。第二步显示在线模型 Select（空列表允许手填模型 ID）、可选高级项与「保存并测试连接 / 仅保存」，可返回上一步。`source=catalog` 或获取失败必须显示「未能在线验证」，不能把预置目录伪装成在线成功；关闭弹窗清空 Key 与步骤状态。
- 平台设置页按「生成与执行 / 依赖与安全 / 平台服务」分组，设置项统一用 `SettingsSection`：默认折叠（生成并发数首次默认展开），折叠后仍显示状态摘要；允许多开并按用户 localStorage 记忆展开状态，内容用 `AnimatedDisclosure keepMounted`，折叠不丢未保存草稿。平台设置页包含并发数与两个独立开关「生成超时 / Token 上限」；两项默认关闭并显示「不限制」，开启后才可编辑阈值。保存只影响新任务，文案必须说明费用与轮次安全闸仍保留。平台设置页另有 `WeatherServiceCard`「天气服务」：启用 Checkbox 默认关（关闭时顶栏天气整块不渲染），开启后才可编辑 API Host / 凭据 ID / 开发者 ID / 项目 ID / Ed25519 私钥；私钥用 `Textarea`（等宽、`rows=4`）且**只写不读**——已保存时显示「已配置私钥」与「更换私钥」，接口永不回传私钥原文或密文，留空提交表示保持不变。卡片底部说明「天气数据由平台统一调用和风接口，成员只需选城市」，并给出控制台注册与上传公钥的指引文字（不含任何真实凭据）。技能 `/skills` 所有成员可见，页面标题「技能」，不再显示技能数量标题与「加载顺序」说明卡（优先级规则在 AGENTS.md 与项目技能弹窗文案里维护）；admin 在页面头部右侧有两个图标按钮（Tooltip：「上传技能文件」打开 `SkillUploadDialog`、「从仓库安装」打开 `SkillRepoImportDialog`），卡片支持查看 / 编辑 / 删除；member 右上角显示「只读」Badge。项目技能在项目详情内管理。
- 个人中心新增 `PersonalMemoryPanel`：默认关闭，启用后可添加 / 编辑 / 删除；每条作用域为「仅自己 / 所有项目」，前者 secondary Badge、后者 warning Badge。新建 private 可直接保存；新建 shared 或 private → shared 必须先弹 `AlertDialog` 说明「其他成员可能在运行记录、摘要或成果里看到」，确认后才带 `confirmShared: true` 提交。已是 shared 的正文编辑不重复确认。关闭后编辑 / 新增禁用，但删除旧数据保留。
- 「个人中心」（`/account`）用 `SegmentedTabs` 分「个人资料 / 模型与 Key / 个人记忆 / 账号与安全」，默认个人资料，`?tab=keys` 直达 Key 分区（「添加 Key」主按钮只在该分区显示），`?tab=security` 直达账号与安全。「模型与 Key」分区顶部是 `PromptOptimizeCard`（提示词优化开关，按人，默认关；开启后创作区出现「优化提示词」按钮，每人每日 20 次，使用该人的默认 Key，会产生费用）。个人资料卡左侧为大头像（`UserAvatar`：真实头像或昵称首字回退）与「更换头像 / 移除」，右侧昵称、只读邮箱、个人简介（≤ 200 字，带字数计数）、**天气城市**（管理员未开启天气服务时整行不渲染；已开启时显示当前城市与「更换 / 清除」，未设置时显示「未设置」与「选择城市」；城市选择用 `Dialog` + `SearchInput` 调 GeoAPI 搜索，候选行显示「城市 · 上级行政区 · 国家」，选中即保存，只存这一个地点的名称与坐标，不做城市列表缓存）；下方「活跃与用量」4 张 `gap-0 py-4` 指标小卡：近一年 Token 消耗、日峰值、连续活跃、累计活跃，并附 Token 构成说明。「账号与安全」分区为两张卡：**修改密码**（当前密码、新密码至少 10 位、确认新密码，三个字段同一套表单校验并给出中文 `role="alert"` 错误；默认勾选「同时退出其他设备」，成功后清空表单并 toast，当前设备保持登录；复用 better-auth `/api/auth/change-password` 并映射英文错误）与**登录与设备**（「退出其他设备」调 `/api/auth/revoke-other-sessions`、「退出登录」调 `/api/auth/sign-out` 后清空查询缓存并跳 `/login`；退出登录可逆且无数据丢失，不需要 `AlertDialog` 二次确认；文案说明后台运行中的生成任务不会中断）。顶栏右侧头像 + 昵称 / 邮箱整体链到 `/account`，不再放「退出」按钮；项目成员弹窗复用同一 `UserAvatar` 展示头像。
- 仓库安装用 `SkillRepoImportDialog`：GitHub 地址 / owner/repo 输入 → 异步解析 Skeleton → 候选技能单选卡（等宽名称、描述、仓库路径）→ 安装进度 → 成功卡显示名称、commit 与「下一次生成生效」。活跃任务 1.5s 轮询；失败显示服务端中文原因；运行中不允许关闭弹窗。平台技能 admin 可安装，项目技能 editor+ 可安装，viewer 无入口。
- 下拉一律 Radix `Select`（`SelectTrigger`、`SelectValue`、`SelectContent`、`SelectItem`）；空值选项用哨兵值（见 Settings 的 `__model_default__`），不要用空字符串。操作菜单（会话「…」、运行「…」、项目详情头部「更多」等）统一用 `components/ui/dropdown-menu.tsx` 的 `DropdownMenu` 封装：内容为玻璃浮层 + `rounded-xl`（进出场由 Animate UI primitive 负责），项 `rounded-lg px-2.5 py-1.5`、高亮 `data-[highlighted]:bg-accent`，破坏性项 `text-destructive data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive`；不要在页面里手写 `rounded-md border bg-popover shadow-md` 的旧式菜单，也不要用原生 `DropdownMenu` 原语直接拼样式。
- Composer 内联工具（材料、模板、优化提示词、模型 Select、开始生成、进行中）统一 `rounded-md`，不使用胶囊形 `rounded-full`；模型 Select 用 `size="sm"`（h-8）+ `rounded-md bg-muted text-xs`，文本按钮去掉装饰图标（材料 / 模板 / 优化提示词），开始生成加 `rolling`，pending 仅保留 `Loader2`。「优化提示词」仅在用户开启提示词优化后显示：ghost xs，无提示词时禁用并给 `ReasonTip`，pending 时 `Loader2` + 「优化中」，结果弹窗并排对比原文与优化后，用户选择是否替换（不直接覆盖）。
- 勾选用 `components/ui/checkbox.tsx`（Animate UI `Checkbox` primitive：勾选时勾号描边画入、取消时画出，reduced-motion 下瞬时）+ `Label htmlFor`；`Label` / `Slot` 这类无动效原语仍直接用 `radix-ui`。
- 错误文案 `role="alert"` + `text-sm text-destructive`，放在提交按钮旁或表单底部。
- 表单网格：`grid gap-4 sm:grid-cols-2`；紧凑内联筛选 `grid gap-3 sm:grid-cols-[1fr_2fr_auto]`。

### Data Display & States

- 表格用 `components/ui/table` 的 `Table*` 组合，外层已带 `table-scroll-shadow` 横向滚动提示；表体内容用 `min-w-[…]` 保证窄屏不挤压；数字列 `text-right tabular-nums`。
- 三态写法统一：
  - loading：卡片 / 列表用 `Skeleton`，表格用 `TableRowsSkeleton`；
  - 空态：`EmptyState`（表格内用 `TableEmptyRow`）；
  - 错误：`ErrorState`（带 `onRetry` 重新拉取）；全局 `QueryCache.onError` 另会弹 toast，`meta: { silentError: true }` 可静音，`meta: { errorLabel: "…" }` 可定制文案。
- 进度条：流程类步骤用 `StepProgress`（`steps` + `current` + `state: pending | active | done | error`），编号固定显示 `01/02/03`，已完成整段 `bg-primary`，进行中显示不定光带，错误整段 `bg-destructive`；运行状态到步骤的映射只在 `lib/status.ts` 的 `runProgress()`。
- 运行过程统一用 `RunStream`（外层面板由页面用 `Card` 包裹）：连接 `/api/runs/:id/events`，实时运行与历史回放共用同一组件；断线显示 `Alert` 提示重连，SSE 彻底不可用时降级为 2s 轮询；文本输出交给 `components/markdown.tsx` 的 `Markdown` 按 GFM 渲染（标题、列表、代码块、表格、链接；原始 HTML 不解析），流式增量约 80ms 批量刷新一次；运行过程窗口只保留外层内容区一个纵向滚动条，文本区仅在停留底部时自动跟随外层滚动，上滚后暂停并在外层视口底部出现「回到底部」；历史回放错误优先展示数据库里的完整 `errorMessage`；上下文压缩进行中显示 `Alert` 提示，结束后在操作列表追加一条「已整理历史上下文（约 X → Y tokens）」（失败则显示原因）。
- `RunStream` 默认只展示最近 3 轮（`limitRunHistory` / `RUN_HISTORY_TURNS`），更早过程用「显示更早的 N 条过程」展开；最终回复、追问建议与依赖审批始终显示。限量只影响展示，不改变 SSE、历史数据或自动跟随；展开 / 收起时仍保持滚动跟随。
- `RunStream` 的思考过程（`thinking_delta`）：与正文分开累积（同样约 80ms 批量刷新、保留尾部 20k 字、不按 Markdown 渲染），放在 `rounded-lg border border-border/70 bg-muted/60` 的折叠面板里（分隔线 `border-border/70`）；思考进行中自动展开，标题 `Loader2` 旋转图标 +「思考中…」（结束后 `Brain` +「思考过程（N 字）」），正文 `whitespace-pre-wrap` 弱化色显示思考原文、不设内部纵向滚动（随运行过程外层滚动，实时输出由外层跟随到底部）；出现正文 / 工具动作 / 压缩 / 结束时自动收起为「思考过程（N 字）」，点击可展开或收起（`aria-expanded`，右侧 `ChevronDown` 旋转）；历史回放同样默认收起。思考正文 / 参数截断 / 状态说明等次级文字一律 `text-xs`（代码类才保留 `text-[11px]`）。`RunStream` 最终回复卡用 `rounded-lg bg-success/10 p-3`（不再叠描边），标题 `text-foreground` + `CircleCheck`（`text-success`）；非最终正文块 `rounded-lg bg-muted/60 p-3`；Turn 分隔线 `bg-border/70`；「回到底部」不带图标，阴影走 `shadow-(--shadow-soft-sm)`（或浮层 `--shadow-overlay`）。工具卡 `ToolCallCard` 外壳 `rounded-lg bg-muted/60`，错误态改为 `bg-destructive/5 ring-1 ring-destructive/30`（不再用边框），内部 pre `bg-muted`，摘要块 `rounded-lg bg-background/60`。
- `RunStream` 的工具卡片（写入内容 / 调用参数 / 工具结果）与 `RunFilesPanel` 的文件列表同样不设 `max-h-*` 或内部纵向滚动，内容随运行过程外层滚动；仅代码块、表格等需要横向滚动时保留横向 `overflow-x-auto`。
- **追问建议**：Run `succeeded` 后，在「最终回复」下方渲染 `rounded-lg bg-muted/60` 的「接下来可以继续」块，每条建议是一个 `outline xs` 按钮（`h-auto whitespace-normal text-left`，长句可换行），右侧 `ghost xs`「在新会话中继续」。点击只把建议填入创作区（已有草稿时追加并 toast 提示），**不自动发起**（规则 25）；「在新会话中继续」从当前 Conversation 的最新上下文走派生（`POST /api/conversations/:id/derive`）并预填，与查看哪条历史 Run 无关。viewer / 已归档 / 无上下文 / 活跃会话不传回调，按钮禁用。失败 / 中止的 Run 不显示（API 只对 `succeeded` 返回 `suggestions`）。
- `RunStream` 的工具动作列表每行是「`·` 动作名 + 关键参数 `detail`」：动作名 `shrink-0`，参数用 `font-mono text-[11px] text-muted-foreground/80 truncate` 单行截断（`title` 悬浮显示完整摘要），窄屏不撑破布局。
- 正在查看的运行写进 URL 的 `run` 参数（`?run=<runId>`）；运行记录列表的「查看过程 / 查看进度 / 收起过程」按钮切换它，当前查看的行用 `bg-accent/60` 高亮。
- 提示词与勾选材料按项目防抖 500ms 存 `localStorage`（key `phalanx:project-draft:<projectId>`）：进入项目恢复一次并弹 toast「已恢复上次未提交的内容」附「丢弃」操作；提交成功清空草稿与表单；勾选集合与已解析材料取交集，删除 / 失效项自动剔除。
- 平台设置页新增 `EgressAllowlistCard`：启用 Checkbox 显示「仅白名单可访问 / 不限制」；额外域名为每行一个的等宽 `Textarea`，格式无效逐项提示。底部状态区显示「等待应用 / 已生效 N 个 IP / 未启用」、最近同步时间与解析失败原因，生效域名列表可折叠查看。保存后轮询到 `syncedAt` 非空才显示已生效。
- 项目记忆用 `ProjectMemoryDialog`（`components/project-memory-dialog.tsx`，`sm:max-w-2xl`）从项目详情页头部的「项目记忆」图标打开，不设一级菜单：标题行显示已确认记忆数、关闭 Badge 与待确认建议数。启用 Checkbox 控制 `projects.memory_enabled`；关闭后所有编辑与建议操作禁用，只保留重新开启。正式记忆卡区分「手动添加 / Agent 建议」；建议卡使用可编辑 Textarea，成员可修改后「采纳」或「拒绝」，pending 建议绝不显示成已生效记忆。viewer 只读（启停禁用，无增删改与采纳 / 拒绝入口）。
- 工作台中间栏用 `flex h-full min-h-0 flex-col gap-3 overflow-hidden`：上方运行过程（或空占位）`min-h-0 flex-1`，运行过程面板为无描边浮雕 `rounded-xl bg-card shadow-(--shadow-soft)`，内容区是唯一纵向滚动容器（`overflow-y-auto`），RunStream 时间线、思考过程、工具卡片输出与 `RunFilesPanel` 文件列表都不得再设内部纵向滚动，避免嵌套滚动条；实时跟随与「回到底部」按钮作用于该外层滚动容器。下方 Composer 固定底部（`shrink-0`），同为无描边浮雕 `rounded-xl bg-card shadow-(--shadow-soft)`，聚焦时容器 `ring-[3px] ring-ring/40`，内部 Textarea 去掉自身边框 / 聚焦环；项目技能与项目记忆不再放在中间栏，改由头部弹窗打开。创作输入框 `Textarea` 限高 `max-h-40` 并在内部滚动时隐藏滚动条，参考材料列表与 Composer 外层也隐藏滚动条（`.no-scrollbar`，外层保留 `overflow-y-auto` 仅作极矮视口兜底）；材料面板 `border-t border-border/70`，材料行 `rounded-lg bg-muted/60 hover:bg-muted`（不再 `bg-background/60`），删除确认 `AlertDialogAction` 带 `variant="destructive"`；工作台内不得出现可见的输入框 / 外层滚动条，Composer 也不得被顶出视口。三个 Resizable Panel 都必须 `min-h-0 overflow-hidden`。空占位（未选会话）用 `rounded-xl border border-dashed border-border/70 bg-muted/40`，提示文字 `text-sm text-muted-foreground`（`text-xs` 也可，按现有），不带装饰图标。
- 项目技能用 `ProjectSkillsDialog`（`components/project-skills-dialog.tsx`，`sm:max-w-2xl`）从项目详情页头部的「项目技能」图标打开：标题行显示技能数量；列表项显示 `font-mono` 名称（`fileCount > 1` 时紧跟「N 个文件」，1 个文件不显示）、最多两行描述，右侧为「编辑」（editor+ 且未归档）或「查看」按钮，点击打开 `SkillDialog` 查看 / 编辑完整 SKILL.md，关闭后仍回到技能列表弹窗；删除按钮仅 editor+ 可见，走 `AlertDialog`（说明附带文件一并删除、之后的生成不再加载它），归档时禁用。底部「从仓库安装」仅 editor+ 且未归档（说明支持公开 GitHub 仓库）；`SkillUploader` 仅 editor+ 渲染（归档时禁用），说明「下一次生成生效」；viewer 只看到只读技能列表与「查看」入口（无删除与上传区），空态文案为「项目还没有自定义技能」。弹窗底部新增「技能自进化建议」分区（`rounded-lg bg-muted/60`）：Checkbox 开关（按项目，默认关；`PATCH /projects/:id/skill-evolution`），开启后显示「查看建议」按钮与建议列表（`GET /projects/:id/skill-suggestions`），每条建议显示名称、描述、推荐理由，操作「采纳并起草」（`POST …/accept`，由前端新建会话起草）与「忽略」（`POST …/dismiss`）；30 天未采纳自动过期（`expires_at`）。
- 技能弹窗用 `SkillDialog`（`sm:max-w-2xl`，`max-h-[90vh] overflow-y-auto`）：打开时通过单条详情接口拉取完整 `SKILL.md`，加载中 `Skeleton`、失败 `ErrorState`（可重试）。标题可编辑时为「编辑技能」、否则「查看技能」，描述说明保存后下一次生成生效（frontmatter 的 name / description 会进入模型技能索引）或只读原因（项目已归档 / 只读权限）。内容区顶部左侧显示技能名、右侧字节计数 `N / 64KB`（超限 `text-destructive`），主体为等宽字体 `Textarea`（`rows≈18`、`spellCheck=false`、只读时 `readOnly`、底色 `bg-muted/60`）与 frontmatter 格式提示；有附带文件时在下方展示 `rounded-lg bg-muted/60` 清单（标题 `border-b border-border/70`「附带文件（N 个，随技能目录提供给模型；当前仅支持上传与查看清单）」，`aria-label="技能附带文件"`，每行 `font-mono` 路径 + 右对齐 `tabular-nums` 大小，`max-h-32` 可滚动）；可编辑时「保存修改」在未改动 / 空内容 / 超限 / 保存中时禁用，成功后 toast「技能「name」已保存，下一次生成生效」并关闭；只读时底部仅「关闭」按钮。
- 分享弹窗用 `ShareDialog`：创建区为版本 / 有效期双列 Select 与可选 4~8 位数字密码；创建成功在 `bg-primary/5` 卡片里展示二维码、只读链接与复制主按钮。分享记录每张卡显示版本、状态 Badge、是否有密码、总访问数、到期 / 最近访问；「二维码」「按天统计」折叠展开，撤销走 `AlertDialog`。链接用 `font-mono text-xs` 只读 `Input`，获得焦点全选，不能只显示一次。
- 生成向导用 `PromptLibraryDialog`（`sm:max-w-4xl`，`max-h-[90svh]`，`sm` 以上固定 `h-[min(90svh,48rem)]` 避免切换状态时高度跳变，`flex flex-col overflow-hidden`，弹窗本身不滚动；`sm` 以下主体改单列整体滚动、底栏始终可见）：不再分「生成向导 / 模板库」tab，统一标题「生成向导」，描述说明用结构化信息生成提示词或从项目模板快速开始，填入后仍可修改、不会直接发起生成。`sm` 以上主体双栏 `sm:grid-cols-[16rem_minmax(0,1fr)]`，左栏为「起点」：上方「任务类型」用单列紧凑卡片按钮（名称 + 完整描述两行内，`aria-pressed`，选中态 `border-primary/60 bg-primary/10`）选择 4 个内置模板，切换类型重置该类型的默认受众 / 场景 / 页面结构 / 视觉风格并保留已填的核心需求与额外约束；下方「项目模板」用紧凑行（名称 + 两行摘要，选中高亮），点击在右栏只读查看完整提示词，行本身不带操作按钮；模板空态为虚线框文字（「还没有项目模板」+ 一句说明，不用 `EmptyState` / GIF）；左栏底部在 editor+ 且未归档时显示「保存当前提示词」（无提示词时禁用并配 `ReasonTip`），点击在右栏进入编辑态并预填创作区当前提示词。右栏三态：向导态 = 字段表单（目标受众、使用场景、核心需求与功能、页面结构、视觉风格、必须包含或遵守）在右栏上部内滚 + 底部常驻「实时预览」只读框（`field-sizing-fixed`、固定高度、内部滚动并隐藏滚动条），编辑上方字段时预览始终可见；模板态 = 名称 + 「项目共享」Badge + 只读提示词 `Textarea` 撑满右栏，右上角「编辑」「删除」（`AlertDialog` 确认）；编辑态 = 模板名称 `Input` + 提示词 `Textarea` 表单，保存成功后选中该模板并在缓存中更新。底栏 `shrink-0 border-t border-border/70`：向导态左侧字数 `N / 4000`（超限 `text-destructive`，超限禁用走 `ReasonTip`），右侧「另存为项目模板」（仅 editor+ 且未归档，把当前生成结果带入编辑态）与主按钮「填入创作区」；模板态左侧字数、右侧主按钮「使用模板」；编辑态左侧说明、右侧「取消」与「保存模板」。内置模板不写库；模板只填入创作区（`onApply` 后关闭并 toast），不自动发起生成。
- 会话弹窗用 `SessionDialog`：上下文占用用 2px 进度条与百分比，85% 以上 `bg-destructive`；消息 / 累计 token / 费用三列统计卡。整理与重置不改动站点文件，重置必须 `AlertDialog` 说明旧对话不再带入；整理后 token 若是估算值必须显示「估算」Badge，不冒充精确值。
- 服务器资源面板用 `ServerResourcesPanel`（管理「监控 → 服务器资源」分区）：标题行右侧 `outline sm`「立即刷新」，下方四张 `Card className="gap-0 py-4"` 指标卡（CPU 使用率 + 核数 + 1 / 5 / 15 分钟负载、内存使用率 + 已用 / 总量 / 可用 / 交换、磁盘（数据盘）已用 / 总量 / 可用、系统运行时间），大数字 `text-2xl font-semibold tabular-nums` 配 `h-2 rounded-full` 进度条（≥85% `bg-destructive`、≥70% `bg-warning`、其余 `bg-primary`，无法获取为 `bg-muted-foreground/40`；轨道与填充都用 `rounded-full`，管理页日用量条形图同规则）；`refetchInterval` 5 秒，三态为 4 个 `Skeleton h-32 rounded-xl` / `ErrorState` / 数据态，底部说明指标取自宿主机内核视图且不落库。
- 项目多角色权限：`owner`（所有者）可管理成员、归档与全部编辑操作；`editor`（可编辑）可上传 / 查看 / 编辑 / 删除材料与项目技能、发起与取消运行、切换当前版本、改名称与目标；`viewer`（只读）只能查看预览、版本、运行过程、项目技能全文（只读 `SkillDialog`）并下载源码，看不到技能上传区与删除 / 编辑入口；platform `admin` 视同 owner。权限由服务端 `access.ts` 强制，前端按 `GET /api/projects/:id` 返回的 `role` 做界面门控：非 owner 的项目在标题区显示角色 Badge；viewer 的创作区显示纯文字只读提示块代替表单，头部仍可打开「项目技能」「项目记忆」弹窗做只读查看（无上传 / 删除 / 编辑 / 启停入口）；「成员」按钮所有成员可见（弹窗内非 owner / admin 只读）；「编辑」仅 editor+；归档 / 恢复仅 owner / admin；「设为当前版本」与运行中的「取消当前运行」仅 editor+ 且未归档。
- 项目列表顶部有两组分段筛选：归属（全部 / 我创建的 / 我参与的，URL 参数 `scope`）与状态（进行中 / 已归档，`status`）。项目卡片标题行左侧为 `size-9` 圆角 `bg-primary/10 text-primary` 默认项目图标（`FolderKanban`，`aria-hidden`），右侧为参与人数（`Users` `size-3.5` + `tabular-nums` 数量，含所有者，`title="参与人数"`，读屏文案含「人参与」），已归档 Badge 与参与人数并排；非 owner 的项目卡片显示角色 Badge，viewer 卡片主按钮文案为「查看项目」，其余为「继续创作」。
- 个人中心「活跃与用量」的每日 Token 热力图用 `UsageHeatmap`（`components/usage-heatmap.tsx`）：7 行（周一至周日）× 周列，月份标签在列上方；默认「近 3 个月」（当前周起往前 14 个周列，360px 宽即可完整显示；≤ 350px 再缩一档格子），可切「近一年」（`xl` 以上放大到 17px 格并完整铺开，窄屏在卡片内横向滚动、不撑破页面，`lg` 以下底部提示「左右滑动查看」）。无消耗日与范围外占位不显色阶；有消耗日按当前范围单日最高值开方分 4 档（`--heat-1`…`--heat-4`），切换范围即按新范围峰值重算。单格是按钮（roving tabindex，`aria-label` 含完整日期与用量）：方向键上下移一天、左右移一周，Home / End 跳至当前范围首尾；悬停、键盘聚焦或点按用玻璃浮层（`rounded-xl border-border/80 bg-popover/95 dark:bg-popover/85 backdrop-blur-xl shadow-(--shadow-overlay)`，即时出现、不加入场动画）显示日期（今天带标注）、Token 与估算费用（> 0 时）。底部左侧「少 → 多」图例，右侧显示当前范围合计 Token 与「有消耗 N 天」——「有消耗」只统计 Token > 0，不与「活跃」（有运行或会话操作）混用。
- 归档项目为只读：不能生成新版本、上传或删除材料与技能、切换当前版本（禁用按钮一律 `ReasonTip` 说明「项目已归档，恢复后…」）；仍可编辑名称与目标（editor+）、查看 / 打开历史版本预览、下载源码、查看运行回放。
- 成员归因：运行记录与运行过程卡片显示发起人（`userName 发起`），版本列表与预览脚注显示生成者（`createdByName 生成`），`userName` / `createdByName` 为空时省略不占位。
- toast 统一用 `sonner` 的 `toast.success / toast.error`（已挂 `<Toaster />`），页面不自己造提示条。
- 时间展示用 `new Date(x).toLocaleString("zh-CN")`；元信息用 `text-xs text-muted-foreground`。

### Dialogs & Feedback

- 撤销分享链接与删除材料、删除 Key、撤销邀请、禁用成员、归档项目等需确认的操作一律 `AlertDialog`：标题说明动作，描述写清后果，破坏性操作确认按钮 `variant="destructive"`，按钮文案用具体动词（不用「确定」）。
- 需要编辑少量字段（如项目名称 / 目标）用 `components/ui/dialog.tsx` 的 `Dialog`：由父组件在打开时条件挂载、关闭即卸载，表单初值直接取自当前对象，不写同步 `useEffect`；保存中禁止关闭，成功后 toast 并失效相关查询。
- 需要解释的禁用态 / 风险徽标用 `ReasonTip`（hover / focus 均可见）。
- 全局错误兜底：`ErrorBoundary` 根级包整个应用、页级包 `<Outlet />` 并以 pathname 为 `resetKey`；页面内部无需再包。

### Theme

- **暗色是默认主题**：`ThemeProvider`（`next-themes`，`attribute="class"`，`defaultTheme="dark"`，`enableSystem={false}`，`storageKey="phalanx-theme"`）在 `main.tsx`；`index.html` 内联脚本在渲染前预置 `.dark` 防闪白——除显式 `light` 外一律视为暗色，旧版 `system` 等历史值归一为 `dark`。改 key 必须两处同改。
- **浅色是同源备选**：与暗色共用靛蓝色相、圆角、镂空 / 浮雕规则；所有新增页面与组件必须同时在暗色（默认）与浅色下检查，不得只做一套。浅色下的浮雕成立条件是「浅灰页面底（L .955）+ 白卡片 + 无边框 + 定向双色阴影 + L .90 的 `--border` 分隔线 + L .93 的 `--muted`（嵌套块至少 `bg-muted/60`，在白卡片与页面底上都压深一档）」；不要在白卡片上叠低浓度灰（`/20–/40`）或依赖浅灰细框来组织信息。
- **先定规则再双主题落地**：结构与语义类修复（去装饰图标、嵌套块实色化、危险操作公式、下拉玻璃、圆角 / 字号收敛、行高亮 `bg-accent/60`）同时作用于两套主题；浅色专属的 token 与可读性调整先在浅色下验收，暗色 token 调整待浅色定稿后再套用。任何一步都不得让暗色默认主题出现视觉回归。
- 顶栏玻璃、浮层玻璃、`.app-shell` 顶部氛围光都通过 CSS 变量随主题切换，不在组件里写死 `dark:` 颜色（只有不透明度/玻璃浓度这类微调用 `dark:` 前缀）。
- 切换入口是顶栏 `ThemeToggle`（内部调用 `runThemeTransition` 加 `.theme-transition` 过渡），页面不要自建切换按钮。
- 登录 / 注册卡片沿用暗色 token（`bg-card` / `--primary` / `--primary-foreground`），不设浅色作用域；品牌标识复用顶栏 `BrandBadge`，不另造一套头像色。
- `Toaster` 跟随 `resolvedTheme`（`light` / `dark`），不写死主题。

### Auth Pages

- 登录 / 注册统一走 `AuthShell`：全屏品牌时刻（恒定靛蓝背景，不随明暗主题切换），根节点挂 `.dark scheme-dark`，页面级文字用白色系（`text-white/xx`）；表单卡片直接沿用暗色 token（`bg-card`、暗色 `--primary` 与 `--primary-foreground`），不再设浅色作用域，保证与系统默认主题一致。
- 背景：`assets/auth-bg.jpg`（靛蓝方阵与电路光纹，品牌标意象）`bg-cover bg-center` 铺满，叠 `brand-ink` 遮罩压暗左上品牌角、顶部、中段与底部，背景亮度与饱和度比纯图略收（`brightness(0.92) saturate(0.94)`）；背景 38s 缓慢漂移（`.auth-backdrop-drift`）并随指针做 ±26px / ±18px 视差（`.auth-parallax`，0.4s 缓出跟随），遮罩层（`.auth-overlay`，±6px / ±4px）与左栏文案、表单卡片（`.auth-depth`，±4px / ±3px）沿指针方向轻微同向位移，与反向的背景形成前后层次；位移均由 `--auth-px/--auth-py` 驱动，reduced-motion 或触屏不启用。不再叠加浮尘、光斑、暗角或卡片聚光。
- 桌面分栏：`lg` 以上 `lg:grid-cols-[1.08fr_1fr]`；左栏品牌区（`p-12`）左上复用顶栏 `BrandBadge` + 白色「Code Phalanx」，无右侧导航、主题切换；左栏垂直居中左对齐主标语「把 Agent 编入团队」，拆成「把 Agent / 编入团队」两行大字（`text-5xl xl:text-6xl`、`font-semibold`、`tracking-tight`），仅 `Agent` 用 `--primary` 提亮，其余白色；右栏垂直居中表单卡片。窄屏隐藏左栏，把同一品牌锁存放在卡片上方，并在品牌下方以紧凑一行（`text-sm text-white/70`）显示同句标语。
- 页面保持极简：只有一句主标语，不放副标题、能力列表或多行营销说明文案；只有品牌、单句标语、居中表单卡片与底部一行。
- 表单卡片：暗色玻璃卡片（`Card max-w-sm` + `bg-card/85` + `border border-white/10` + 顶部高光线 + `backdrop-blur-xl` + `shadow-(--shadow-lift)`），`CardHeader` 只保留单个标题（登录页「登录」，注册页「注册」），不要 `CardDescription`；外层 `.auth-rise-in` 入场且不带 `filter`（祖先 filter 会截断卡片 `backdrop-filter` 采样）。字段 `space-y-1.5` + 裸 `Input`（暗色 token 生效，无图标前缀）；主按钮 `size="lg"` + `rolling`，按钮、链接、勾选框与错误文案全部走暗色 token（与工作区一致）。登录页密码下方放 `Checkbox`「记住我」（默认勾选，`htmlFor` 关联 `Label`，`text-sm text-muted-foreground`），不额外加说明文案；注册页不放。
- 底部：`MarchDecor` + 单行小字「仅限受邀成员」（`text-xs text-white/70`）；桌面端放在左栏左下角与品牌锁存上下呼应，窄屏放在卡片下方居中。整个页面的入场与氛围动效只做展示，不得延迟表单交互，reduced-motion 下停在终态。
- 矮屏收紧：`@media (min-width: 640px) and (max-height: 760px)` 下收紧 `.auth-main` 的上下内边距，保证 1280×720 下注册表单完整落在首屏。

## Do's and Don'ts

### Do

- 新页面先套 `PageHeader` + `Card` + 三态（Skeleton / EmptyState / ErrorState）骨架，再填内容。
- 新页面 / 组件先在暗色默认下设计，再切浅色复查；写 `dark:` 只用于玻璃浓度等微调，颜色语义一律走 token。
- 状态一律用 `lib/status.ts` 的函数；新增状态先改它。
- 数字用 `tabular-nums`；元信息用 `text-xs text-muted-foreground`。
- 颜色、阴影、圆角、动效、氛围光只用既有 token；需要新 token 先改 `apps/web/src/index.css`（`:root` 与 `.dark` 成对）。
- 浮层（Dialog / AlertDialog / Select / Tooltip / 下拉菜单 / toast）统一使用玻璃浮层公式；普通卡片保持实色浮雕。
- 新增交互后同时检查暗色与浅色两套主题以及窄屏（`sm`/`lg` 断点）。
- 新卡片 / 弹窗内需要分组时先试 `rounded-lg bg-muted/60`；只有可点击选择卡、调用提示、虚线空态与拖拽区才配边框，且分别用 `border-border/70`、`border-primary/30 bg-primary/5`、`border-dashed border-border/70`、`border-dashed border-primary/60 bg-primary/10`。
- 新操作菜单用 `DropdownMenu` 封装、新浮层用 `rounded-xl` 玻璃（`Tooltip` 例外用 `rounded-md`）；新行内危险操作按两种公式之一，并确认 `AlertDialogAction` 带 `variant="destructive"`。

### Don't

- 新增平行色板或自造 hex、`text-slate-*`、`bg-white`、`text-gray-*` 等不映射主题的类；语义色不要写死 Tailwind 调色板（如 `text-amber-600`：警告文字 / 图标用 `text-warning-strong`，warning Badge 用 `bg-warning text-warning-foreground`；文件树、思考 / 工具图标等小面积着色同样不得写 `text-sky-500` / `text-emerald-500` 等固定色）。
- 把登录页的品牌背景图与大面积光纹搬进工作区；工作区氛围光只允许 `.app-shell` 顶部极淡的径向光。
- 给 `Card` 加 border 或自写 shadow；默认给静态卡片挂 hover 浮动；给普通卡片加 `backdrop-filter`。
- 同一状态在不同页面用不同 Badge variant。
- 用 `window.confirm` / `window.alert`；破坏性操作必须 `AlertDialog`。
- 用 `disabled` 按钮却不说明原因。
- 随意加字号档位或加 `letter-spacing` 造层级。
- 给带文字的按钮、导航、卡片 / 弹窗标题、面板标题行、筛选 tab、Badge、输入框前缀加装饰图标；图标只用于必须区分的场景（见 Icons）。
- 把控件做成胶囊形（`rounded-full` 只留给 Badge、进度条、头像）；控件统一 `rounded-md`，嵌套块 / 列表行 / 代码块 / 选择卡 `rounded-lg`，卡片与浮层 `rounded-xl`（`Tooltip` 用 `rounded-md` 避免胶囊化）。
- 在嵌套块上继续叠 `border border-border/70` 小盒或 `bg-muted/20–/40` 的低浓度灰（浅色下不可见）；分隔线写成 `border-border/60`。
- 新增 `text-[10px]` 或正文用途的 `text-[11px]`（仅 `font-mono` 代码 / 路径可用 `text-[11px]`）；用 `animate-pulse` 代替 `Skeleton`。
- 引入外部图库 / 随机网络表情包 / 与靛蓝像素品牌无关的 GIF（天气图标专项的 Meteocons 除外）；把 `MarchDecor` 或其他动图放到标题、按钮文案、静态卡片或数据表格里。GIF 只用于空态 / 预览占位 / 进行中指示，且 reduced-motion 下必须有静态替代；顶栏天气用 Meteocons SVG，同样必须有静态降级版。

## Dark Mode & Accessibility

- 暗色是默认与首要验收主题；所有颜色走 CSS 变量（浅色 `:root`、暗色 `.dark` 成对维护），文字与背景对比度以 WCAG AA 为底线（正文 ≥ 4.5:1，大号标题 ≥ 3:1）。
- 原生控件（iframe 预览、二维码）有意保留白底：`bg-white` 只允许出现在这两处，并需配浅色边框/内边距避免显得突兀。
- `focus-visible` 环不得移除；可点击的非按钮容器（如项目卡链接）必须自己补 `focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none`。
- 滚动换字的第二层文案必须 `aria-hidden="true"`（读屏只读一份）；进度条当前步骤用 `aria-current="step"`。
- 尊重 `prefers-reduced-motion`：全局规则已把动画压为瞬时，勿另写绕过；依赖位移表达含义的动效（滚动换字、进度光带）还需用 `motion-safe:` 或 `motion-reduce:` 提供静态形态。
- 纯图标按钮必须有 `aria-label`；表单控件无可见标签时必须有 `aria-label`。

## Iteration Guide

1. 改视觉规则 → 先改本文件，再改 `apps/web/src/index.css`（`:root` / `.dark` / `@theme inline`）。
2. 加组件 → 放 `apps/web/src/components/ui/`，基于 `@animate-ui/react/primitives/radix-ui`（浮层与带状态的控件）或 `radix-ui`（仅 `Label` / `Slot` 这类无动效原语）+ `cva` + `cn`，不要在页面里手写重复控件。
3. 加页面 → `PageHeader` + 三态 + 暗色 / 窄屏走查。
4. 加状态 → 先补 `lib/status.ts` 与本文件「状态语义权威表」，再落业务代码。

## Known Gaps

- 尚未引入 DataTable / 命令面板 / 帮助系统 / 快捷键；表格与三态目前按页用 `Table*` + 组件组合。
- 运行流（`RunStream`）当前只展示状态、阶段、工具活动、文本输出与用时，思考过程与 token / 费用明细在后续「运行体验」步骤补。
- 项目已支持多角色成员权限模型（`project_members`：owner / editor / viewer，见 `docs/backend.md`）；成员只能按已注册邮箱添加，尚无邀请链接、所有者转让与成员主动退出。
- 色彩全部为 OKLCH；若外部工具不识别，以浏览器渲染结果为准。
