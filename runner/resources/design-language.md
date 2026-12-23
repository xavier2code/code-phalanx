# 可选视觉风格参考：Belgrade Arbor 式编辑感

> 仅当用户、项目设置或本次任务明确选择这一方向时使用；未选择时不得读取或作为默认风格。
> 参考：https://belgradearbor.rs/en 。借鉴其设计语言，不复制其文案、图片或页面结构。
> 约束：不得引入外部字体、图片、CDN 或在线接口；用系统字体、CSS、内联 SVG 与模板已有依赖实现。

## 一句话

**高级住宅 / 酒店 / 建筑杂志式的编辑感**：沙色与奶油色留白、松绿大块面、铜金细节、serif 大标题、无衬线正文、全幅媒体与克制的动效。安静、昂贵、可阅读，而不是通用后台或花哨落地页。

## 色彩

使用 Tailwind v4 的 `@theme` 在 `src/index.css` 里定义语义 token，组件只引用 token，不另造一套颜色。

| Token | 值 | 用途 |
|---|---|---|
| `sand` | `#f4f0db` | 页面主底色、深色区块上的主文字 |
| `cream` | `#fff4d6` | 卡片 / 浮层底、深色区块上的强调文字 |
| `cream-dark` | `#ccbf99` | 次级文字、细边框、分隔线 |
| `pine` | `#2e3a26` | 深色大块面、正文主色、页头页脚 |
| `green` | `#60735c` | 次级深色块、图标、标签、边框 |
| `gold` | `#a68150` | 主操作、当前状态、细节强调（少量） |
| `dark-grey` | `#3c3c3c` | 正文辅助、深色文字 |

用法：

- 大面积是 **sand / cream + pine 文字**，或 **pine + sand/cream 文字**；不要默认白底紫蓝按钮。
- `gold` 只做主按钮、当前标签、关键数字、细线或小图标；不大面积铺金。
- 边框用 `cream-dark` 或低透明 `gold`，不要重阴影。层次主要靠留白、细线和大色块。
- 图片或插画区域可用松绿 / 铜金的低饱和渐变与内联 SVG 纹理（树冠、建筑立面、网格），不使用外链图片。

## 字体与排版

不加载字体文件，使用系统字体栈：

```css
--font-display: "Noto Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif;
--font-body: "Work Sans", "Inter Variable", -apple-system, BlinkMacSystemFont,
  "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif;
```

- **展示标题用 display serif**：字重 300–400，行高 1.0–1.1，尺寸明显大于普通页面（桌面 64–128px，移动端 36–56px）；中文标题不要强行全大写，英文大标题可 uppercase + 轻微 letter-spacing。
- **正文与控件用 body sans**：14–16px，行高 1.6 左右，字重 400/500。
- **小型栏目标签**：11–12px、uppercase（英文）或短中文、letter-spacing 0.12em、gold/green。
- 标题不堆字重；层级靠尺寸、留白和 serif/sans 对比建立。
- 数字用 `tabular-nums`，指标可稍大但仍克制。

## 布局

- 首屏是**杂志式 hero**：超大标题 + 一句价值主张 + 一个主操作 + 全幅视觉（CSS/SVG 或模板内资源），不要一上来就是表格和指标卡。
- 大留白：区块之间桌面 96–160px，移动端 48–80px；内容最大宽度约 1200–1440px。
- 用非对称网格、错位媒体、sticky 叙事、整屏深色 section 形成节奏；功能模块嵌在叙事里，不把页面做成 dashboard。
- 媒体容器圆角约 20px；按钮与标签用胶囊形；卡片尽量平面、细边框，不要层层浮起。
- 分隔线细而明确（1px，`cream-dark` 或 `gold/40`），常用在栏目上方、列表项之间。

## 组件

- **主按钮**：gold 或 pine 实底胶囊，短文案；次按钮透明底 + green/cream-dark 描边。每屏主操作至多一个。
- **导航**：薄、留白多，serif 品牌名 + 少量 sans 链接；深色 hero 上用 sand/cream 文字。
- **功能标签 / 数据**：小标签 + serif 大数字或标题，细线分隔，不用多彩Badge。
- **表单**：输入平面、细边框、focus 用 gold 细环；错误文案简短中文。
- **页脚**：pine 深色大块，sand 文字，简洁列结构与一条细金线。

## 动效

- 200–600ms，ease-out；用于首屏淡入、媒体轻微缩放、按钮 hover、滚动揭示。
- 可以有 sticky/scroll 叙事，但不能影响阅读与点击；无 `prefers-reduced-motion` 时不要做大幅视差。
- 不用闪烁、霓虹光、弹跳、持续漂浮等廉价效果。

## 不要

- 不要默认白底 + 紫/蓝渐变、不要通用 SaaS 指标卡首页。
- 不要厚重阴影、玻璃拟态、彩虹渐变、满屏圆角卡片。
- 不要外链字体/图片/CDN，不要为了还原来源站而引入其素材。
- 不要牺牲交互：至少保留一个可操作模块（向导、标签切换、筛选、模拟表单、计算器等）。

## 最小落地顺序

1. 在 `src/index.css` 的 `@theme` 定义上述 token 与两个字体栈。
2. 先做 sand/pine 的 hero 与一个 serif 大标题，再把用户要求的核心交互放进后续 section。
3. 用细线、留白、深色 section 与金色细节统一全页；最后检查移动端 390px 下标题不溢出、按钮可点。
