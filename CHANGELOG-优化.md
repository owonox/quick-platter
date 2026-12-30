## v1.5.2
- 修复浅色主题夜间正文看不见：用户主题为浅色背景+深色字，v1.5.1 只把正文提亮成浅色，浅字压在被暗罩压灰的浅背景上直接消失。现夜间开启时消息层整体抬到暗罩之上并自带深色气泡底（.mes 深底 + .mes_block 透明透出），正文/名字/思维链浅色、引用柔和粉、头像略压暗，接近输入法夜间皮肤的对比；酒馆其余界面（顶栏/输入框/QR/背景）仍被暗罩压暗。暗度范围 10%–85%、默认 35%、持久化与阅读字号行为不变；夜间关闭后规则与罩全移除、完全还原主题。仍是静态罩 + 一条合并 style，无滤镜罩、无常驻开销。

## v1.5.1
- 美化夜间调暗加强：暗度上限由 60% 扩到 85%（范围 10%–85%，默认仍 35%，已保存的暗度值兼容不变），滑杆可拖到接近输入法夜间皮肤的近黑背景。
- 夜间开启时正文提亮保对比：聊天正文与名字基色强制为柔和浅色（#e9e4da），背景压暗而文字保持可读；内联彩色文字不受影响，夜间关闭后完全还原。字号与夜间规则合并在同一个 style 元素，仍是静态半透明黑罩 + 一条 CSS，无滤镜、无常驻开销。

## v1.5.0
- 预设分组面板：未分组条目不再统一堆到底部，改沿预设原始顺序段落式渲染——未分组条目在原位置成段展示（每段带「未分组」分隔，管理模式下带「移出分组」按钮），分组整块出现在其第一个条目的位置，组内条目仍按预设顺序；空分组没有原始位置，统一放到列表最后（管理模式重命名/删除/移入照常）。非连续分组（组内条目被未分组条目隔开）时整块在首条目位置出现、未分组段紧随其后，这是预期行为。批量选择（全选未分组/反选/区间选择）、折叠、滚动锚点、管理模式按钮布局不变。
- 长按轮盘去掉全屏功能，45° 按钮改为「美化」：点开面板含夜间调暗与阅读字号两项。夜间调暗为一层整屏半透明黑罩（暗度 10%–60% 可调、默认 35%，不挡触摸，不用反色滤镜、不改主题变量，写死颜色的主题也能整体变暗）；阅读字号只放大聊天正文（90%–160% 每档 10%，同步行高，菜单/按钮/输入框/预设面板字号不受影响，100% 时不注入任何规则），面板内有预览行实时对比。设置存本地 UI 状态，刷新/重启保持；运行时除一层静态罩和一条 CSS 规则外无常驻开销（无定时器/轮询/观察器）。其余 7 个轮盘按钮、书签停留手势不变；编辑定位本版未改动。

## v1.4.0

## v1.4.1
- 书签只存 chatMetadata（随聊天文件），不再存浏览器 localStorage；旧浏览器副本首次加载迁移合并后删除，之后清理残留键。面板小字同步更新。
- 收藏/取消立即同步显示：面板开着当场刷新列表，轮盘书签图标当场更新。
- 存储/性能优化：书签 HTML 内联样式跳过默认值（模拟 20 段消息快照 66KB→33KB，约减半）；不再存从未读取的 avatar 字段。
- 冗余审计（保守）：删除确认无引用的 esc 函数；像素硬钉兜底与诊断 toast 保留（真机曾靠诊断定位面板不可见问题，硬钉仅 rect 异常时触发）；其余函数/变量经引用检查均在用，未删。

- 书签旧数据清理：此前收藏存 chatMetadata（随聊天文件）+ localStorage（浏览器备份）双份，但读取只认 chatMetadata 一份，取消收藏后重藏仍可能读到旧的显示代码的 HTML。现读取时两份合并、按楼层去重取最新并回写两处保持一致；取消收藏/删除写墓碑标记同步两处并校验，旧副本不会把已取消的书签复活；重新收藏强制重新抓取渲染 HTML 覆盖旧数据；列表渲染时检测到旧格式 HTML（含代码围栏、转义原始标签、前端代码块占位）且该楼当前可见时自动重新抓取刷新。
- 书签面板底部加存储说明小字：书签随聊天文件保存（换浏览器/设备打开同一聊天可同步查看），另有浏览器本地备份。

## v1.3.9
- 书签每条消息单独滑动：用户澄清要的是每条消息在一定范围内能单独划看这条内容，同时整个列表板块也能滑动。现条目正文区改成条目自己的滚动窗（限高 260px + overflow-y:auto + overscroll-behavior:contain + touch-action:pan-y），在窗内滑动看全文，滑到底不带动列表；取消原来的限高渐隐截断。点条目或「放大查看」把滚动窗放大到 55vh 仍内滚，再点收回 260px，不再把整条长消息撑进列表。纯文本老书签同样全文进滚动窗（不再 160 字截断摘要）。条目内/列表滑动后松手的 click 位移超过 8px 不误触放大切换。整个列表保持 v1.3.8 的预设面板滚动结构照常可滑。
- 两个滑动条修复：v1.3.8 列表同时有注入的 webkit 原生滚动条和自绘 track/thumb，展开时右边出现两个。现隐藏列表原生滚动条（scrollbar-width:none + ::-webkit-scrollbar{display:none}），只保留自绘滑动条一个（可拖、点 track 跳转）；条目内滚动区用 4px 细滚动条与列表区分。滚动条样式元素已存在时也更新内容，旧版注入样式不残留。

## v1.3.8
- 书签列表滑动+右侧滑动条：滚动结构照抄真机正常的预设面板（.pt-quick-menu-content：overflow-y:auto;flex:1 1 auto;min-height:0，面板只 max-height:80vh 不给确定高度），撤掉 v1.3.7 手动 touch 滚动兜底（其 preventDefault 会锁死原生滚动）。右侧加可见滑动条：注入 ::-webkit-scrollbar 样式，并自绘 track/thumb 随滚动同步（安卓 Chrome 原生滚动条平时不可见），thumb 可拖动、点 track 可跳转，内容不溢出时自动隐藏。
- 点击书签条目改为展开/收起完整消息（取消 220px 限高渐隐看全文，纯文本老书签同样展开全文），不再点击跳转楼层；跳转只保留「跳转」按钮。

## v1.3.7
- 存图歪/头像过大/诡异空白修复：根因是内联计算样式缺 width/flex/position 等布局属性，foreignObject 里没有酒馆样式表，头像按 natural size 撑爆占满顶部、正文列被横向压缩；隐藏的思维链/占位元素没删干净撑出空白段。现内联补齐布局属性，克隆后逐元素修正：display:none/visibility:hidden 整棵删除、思维链整块删除、无文字无图却占高的空占位删除、img 强制原显示尺寸 px + object-fit:cover、头像容器固定 px 不收缩、全部去掉 transform。容器固定宽=原 .mes offsetWidth 并 overflow:hidden，渲染前等图片 load/decode 完成再量高，foreignObject/canvas 严格同比例（单 scale 系数 + viewBox，drawImage 不拉伸），仍只生成一张长图。老版本保存的渲染 HTML 存图/展示前也兜底修正（头像封顶 48px、删隐藏/思维链、去 transform）。
- 书签列表还是滑不动深修：panel 此前只有 max-height 无确定高度，列表不溢出自身、整面板被内容撑高。现 panel 给确定 height:min(82vh,760px)，list 给 max-height:calc(82vh - 64px) + flex:1 1 0 + overflow-y:auto !important + touch-action:pan-y !important 确保自身溢出滚动；再加 JS 手动触摸滚动兜底（touchstart/move 直接改 scrollTop、preventDefault 防全局拦截、松手惯性），原生滚动被主题/全局拦截时也能滑。
- 书签列表条目改酒馆实际渲染效果：用收藏时保存的渲染 HTML 展示（头像小图 40px + 名字 + 渲染正文，主题样式/斜体/引用色保留），适配面板宽度，长内容条目内限高 220px 底部渐隐 +「展开全文/收起」，操作按钮保留。老书签无 HTML 时先从当前聊天补抓渲染 HTML 并回存，补不到退回纯文本摘要。

## v1.3.6
- 书签列表可滑动：列表是 flex 子项此前没设 min-height:0，内容撑满面板后自身不滚动（真机消息区滑不动）。现列表 flex:1 1 auto + min-height:0 独立滚动，加 -webkit-overflow-scrolling:touch、overscroll-behavior:contain、touch-action:pan-y；面板内 touch 事件 stopPropagation 不冒泡到轮盘/长按/编辑守卫，遮罩背景滑动不带动下层聊天。
- 存图所见即所得：不再 canvas 手绘纯文本。存图时克隆该楼 .mes DOM、内联计算样式（字体/颜色/引用色/斜体/气泡背景等）、去掉操作按钮，图片转 dataURL 内嵌后用 SVG foreignObject 渲染，酒馆界面显示什么图片就是什么。收藏时额外保存渲染 HTML+头像+宽度，那一楼不在当前显示范围也能原样存图；老书签存图时顺手补存。跨域图片降级移除并提示，渲染失败退纯文本排版。
- 只生成一张图：取消 2400px 分段多图，长消息生成单张长图（2 倍清晰度），超 canvas 上限（单边 16000/面积 64M）时等比缩小保单张。

## v1.3.5
- 书签面板照抄真机正常的预设面板/区间面板显示方案（用户建议）：jQuery 建 overlay append 到 body，overlay fixed 全屏（width:100%;height:100vh）flex 居中、z-index 10001，panel 是 overlay 内的静态子元素靠 flex 居中（不再 fixed 贴底/像素定位），底色 color-mix(in srgb, var(--SmartThemeBlurTintColor) 92%, transparent) + backdrop-filter blur(16px)，宽 560px/max-width 92vw、max-height 82vh。真机 v1.3.4 overlay 遮罩可见但 fixed panel 不显示，疑似 fixed 参照异常包含块落在可视区外。像素硬钉保留为兜底：rAF 复核 panel rect 不在视口内时，panel 移到 documentElement 独立节点、显式像素 left/top/width 按 visualViewport 贴底并按 rect 偏差反向修正、不透明底色、z-index 100000；诊断仅兜底后仍异常时弹（含 panel rect top/bottom 与 innerHeight）。关闭时 overlay 与 panel 一起移除。

## v1.3.4
- 真机诊断 overlay=375x0 panel=375x355：面板内容存在，但 overlay 高度塌陷，fixed+inset/百分比在该 ST 环境没撑开（疑似祖先 transform/filter 包含块或 body 高度异常）。现 overlay 显式 width:100vw;height:100dvh（fallback 100vh），挂载后校验高度仍为 0 则改挂 documentElement 并动态赋 innerWidth/innerHeight 像素尺寸；panel 改 position:fixed;left:0;right:0;bottom:0 独立贴底定位，不依赖 overlay flex 对齐。移除「正在打开书签…」诊断 toast，尺寸诊断只在修复后仍异常时弹。

## v1.3.3
- 深查书签面板仍打不开（无报错、无面板）：旧面板用 jQuery HTML 字符串 + 内嵌 `<style>` 建 DOM，样式若被清理，overlay 只是 body 末尾的普通 div，在 ST 固定高度布局里落在可视区外。现改原生 DOM createElement 构建、关键布局全部 inline style（position:fixed;inset:0;z-index:99999;display:flex），颜色仍用主题变量带 fallback，直接 append 到 document.body。
- openList 入口加诊断 toast「正在打开书签…」：看不到说明点击没到达 openList；打开后校验面板 rect，尺寸为 0 或已被移除时弹诊断错误。先显示面板外壳再渲染列表，列表渲染异常只在面板内显示错误文本，不影响外壳。

## v1.3.2
- 修复书签面板所有入口打不开：面板 z-index 10000 低于预设/区间面板 10001 被压在下面，升至 10010；打开后 400ms 内忽略背景 click，防停留松手合成 click 立即关闭；openList 加 try/catch 报错提示；书签 text/note 缺失空值兜底。
- 区间面板打开不再自动聚焦输入框、不弹键盘。
- 删除预设面板顶栏书签图标（保留停留手势与区间面板入口）。

# 快捷拼盘 v1.1.1 优化说明

> v1.1.0 作废：上一版改坏了三模块结构（MessageRange/RadialMenu 声明丢失），长按轮盘不出来。
> v1.1.1 以原始源码（2155 行，三模块完整）为底重新做优化，结构未动。

## v1.3.1（2026-12-28）

- 修复书签列表打不开：原停留判定半径只有 27px 且手指一滑出就清零，微抖就永远攒不满 650ms。现停留判定容错：进入书签按钮区（半径放宽）开始累计，短暂滑出（<200ms）不清零，累计停留 450ms 触发，触发时震动+按钮放大反馈，松手不误收藏；计时改 interval，手指静止停留也能触发。
- 书签列表加明确入口：预设快速面板顶栏新增书签图标按钮，区间显示面板新增「收藏书签」按钮，点击直接打开列表，不依赖停留手势。
- 收藏成功提示改为「停留在书签按钮或从预设面板打开列表」。

## v1.2.2（2026-12-28）

- 进管理/编辑模式不再展开所有分组、不再跳回顶部：去掉管理模式强制展开，折叠状态在进出管理、移入移出、重命名、删除等所有重渲染中保持（折叠组组头移入/改名/删除按钮照常可用，点组头可展开）；移入目标组不再自动展开。重渲染前锚定内容区 scrollTop 与第一个可见条目位置，渲染后纠正恢复，左滑进管理停留在原位置。批量选择（反选/区间）只作用于可见条目，折叠组内条目不被波及。
- 能读到柏宝箱的分组改动：柏宝箱在原生界面改分组先改运行时 oai_settings.extensions、落盘预设文件可能延迟，旧版只读预设文件看不到新增分组。现打开面板/每次渲染前优先读运行时 baibaiToolkit 分组，与文件/缓存不同且非空时以运行时为准采用并同步回三格式落盘；本地有待落盘修改时不采用运行时数据防覆盖，运行时为空不覆盖文件数据，拿不到 ST 模块回退文件读取。

## v1.2.1（2026-12-28）

- 修复管理模式批量栏与管理栏重叠：面板是 flex 纵向布局，顶栏/管理栏没设 flex-shrink:0，被条目列表挤压后批量栏溢出压在面板上。现顶栏、管理栏不收缩，内容区 min-height:0 独立滚动；批量按钮改主题背景、窄屏不溢出。
- 分组重命名/删除：管理模式下每个分组头新增铅笔（重命名）和垃圾桶（删除分组）图标按钮。重命名 id/条目不变；删除只删分组、条目回未分组，删前确认；两者三格式同步落盘。
- 修复移出/移入分组后酒馆（柏宝箱）那边不同步：根因是柏宝箱读运行时 oai_settings.extensions 且有自己的分组缓存，只在预设切换/导入/改名/删除事件时重读，只写预设文件它看不到，还可能用旧缓存覆盖。现落盘后同步写 oai_settings 与 promptManager.serviceSettings 的 extensions（三格式），并发出 OAI_PRESET_IMPORT_READY 清柏宝箱缓存、OAI_PRESET_CHANGED_AFTER 刷新其列表；柏宝箱格式补 version:1 与其序列化一致。拿不到 ST 模块时静默跳过，预设文件已落盘、切换预设后仍生效。

## 存储简化
- 分组存预设自身 `extensions.quickPlatterGroups`（完整条目列表，非连续分组不吞中间条目），
  隐藏存 `extensions.quickPlatterHidden`，同时写一份 `entryGrouping` 兼容其他工具，
  删除 `entry_grouping` 重复副本。数据跟随预设文件，ST/TT 复制 data 不丢失，不进 settings.json。
- UI 状态（字号/折叠/滚动位置）存 localStorage `quickPlatter_ui_v1`，600ms 防抖写。
- 分组/隐藏写入预设时 800ms 节流合并；日常操作不再触发 settings.json 全量保存。
- 旧数据迁移：首次运行后台（1.2 秒后）把旧 `extensionSettings.presetTagger`
  的分组/隐藏逐预设迁入预设 extensions（已有新数据不覆盖），全部成功且落盘后
  才删除旧键并保存一次 settings；有预设缺失/失败则保留旧数据下次重试，
  读取时旧数据作兜底。

## 主题自适应
- 轮盘去掉彩虹光晕动画和写死颜色，改 `--SmartThemeBlurTintColor/BorderColor/BodyColor/
  QuoteColor/EmColor` 变量；删除按钮选中态用 EmColor 区分。
- 预设面板/编辑器/区间弹窗的写死颜色换主题变量；删除自带 `pt-theme-light`。

## 分组 UI 与性能
- 管理栏「取消选择」按钮常驻只禁用，管理栏固定最小高度，按钮不增删防误触；
  隐藏计数徽标、全选按钮同样预留位置。
- 选中/取消选择原地更新 DOM，不再整表重渲染。
- 管理模式强制展开所有分组、隐藏条目也可见，条目名可点击打开编辑器查看。
- 打开面板不再全量 getPreset 所有预设：下拉只取预设名，面板只读当前预设；
  条目查找改 Map（原为逐条线性查找）。

## 编辑原地停留
- 长按轮盘「编辑」进入编辑、再次确认、右滑保存，三处都保持长按消息在视口中的
  位置（800ms 内纠正 scrollTop），不再跳回底部；用户主动滚动立即放弃纠正。

## 未改动
- 闲置按钮（315° tags）和全屏按钮保持原样，等想到功能再安排。

## 验证
- `node --check` 通过；三模块声明 PresetTagger/MessageRange/RadialMenu 均在；
  RadialMenu.init、MessageRange.openRangeDialog、PresetTagger.openQuickMenu 均有定义；
  MENU_CONTAINER_ID/BUTTON_CLASS/BUTTONS_CONFIG 定义存在。
- Node harness stub 浏览器环境实际加载：同步加载与初始化定时器全部跑完无异常。
- 未在真实 ST/TT 实测。替换后请试：长按出轮盘、打开预设面板、开关条目、
  管理模式选条目、长按编辑中间消息看是否原地停留。

## 替换方法（MT 文件管理器）
1. 解压 quick-platter-v1.1.1.zip，取出 index.js 和 manifest.json。
2. 旧 index.js 先改名 index.js.bak 备份，再把新文件粘贴覆盖。
3. 重启 TT 或刷新页面，首次等约 2 秒让旧数据迁移跑完。

## v1.1.2 修复（用户实测反馈）
- 预设无法分组：原版 createGroup 是死代码（无 UI 入口），且 v1.1.1 打开面板时清 groupsCache、
  旧 items 无前缀被误规范成 `id:xxx` 与实际 `identifier:xxx` 对不上，分组读不出来。
  修复：顶栏加「新建分组」按钮；管理模式每个分组头加「移入」、未分组区加「移出分组」；
  空分组正常显示；items 统一解析为当前 promptKey（兼容无前缀/id: 旧写法）；
  打开面板不清缓存；新建/移入立即落盘到预设 extensions。
- 删除「隐藏条目」功能：入口、按钮、逻辑、存储全部移除，条目一律显示；
  旧数据里的 hidden 字段忽略（MessageRange 隐藏楼层查询保留）。
- 编辑定位：以 mesid 为锚，1.5 秒窗口内 MutationObserver + scroll 监听锁回原视口位置，
  覆盖 ST focus scrollIntoView 跳顶与退出滚到底；用户主动滚动立即放弃。

## v1.2.0
- 分组三格式同步写入预设 extensions：柏宝箱 `baibaiToolkit.presetPromptGroups`、`entryGrouping`（memberIdentifiers + 起止范围）、`quickPlatterGroups`（兼容旧版）；读取优先级 柏宝箱 > entryGrouping成员 > entryGrouping范围 > quickPlatterGroups > 旧settings。分组 id 稳定不重生，外部扩展改分组后重开面板可读到。
- 管理模式新增批量选择：全选未分组 / 反选 / 区间选择（点起点再点终点），按钮常驻布局稳定。
- 编辑定位改 scrollTop setter 守卫：编辑进/出约2秒内拦截 #chat 程序化滚动写入与 scrollIntoView，用户滚轮/触摸滑动放行，结束恢复原 descriptor。

## v1.3.0
- 编辑定位重做：focus preventScroll 注入 + 会话级 scrollTop 守卫 + resize 恢复 + 触摸意图制 + 原生退出全路径快照。
- 新增收藏书签：轮盘 315° 按钮收藏/取消本楼，停留打开书签列表（搜索/分页/跳转高亮/备注/删除），按聊天存 chatMetadata+localStorage。
- 书签存图：canvas 手绘主题色卡片，长文本分段多图，PNG 保存本地。
