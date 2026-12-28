# 快捷拼盘 v1.1.1 优化说明

> v1.1.0 作废：上一版改坏了三模块结构（MessageRange/RadialMenu 声明丢失），长按轮盘不出来。
> v1.1.1 以原始源码（2155 行，三模块完整）为底重新做优化，结构未动。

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
