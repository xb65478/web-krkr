# System Menu / System Bar Handoff

更新时间：2026-05-17

适用范围：

- Engine repo: `/Users/xiabin/my_work1/krkrsdl2`
- Web repo: `/Users/xiabin/my_work1/web-krkr`

本文只记录当前可续接状态。已否定或已闭合的旧排查路径不再作为下一轮入口。

## 当前结论

SYSTEM/menu 当前有五个关键问题已经闭合：

1. 系统变量启动读取已闭合。
   - Web 端采用 `read-only game folder seed + writable IDBFS overlay`。
   - 首次 profile 从当前游戏文件夹的 `savedata/` non-overwrite seed 到 `/libsdl/krkrsdl2`。
   - overlay 已有文件永远优先，不被 seed 覆盖。
   - 如果随包没有 `.ksd`，Web 侧不伪造格式，而是在 runtime/TJS ready 后调用游戏自己的 `kag.saveSystemVariables()`，再 `FS.syncfs(false)`。
   - `diag_savedata_overlay.js` 已验证 seed 场景和 create 场景都能读回正确 TJS object。

2. SYSTEM 设置项即时 UI 写回已闭合。
   - 用户手动回归确认：点击“未读跳过”“已读自动跳过”后，设置项 UI 有应有反馈。
   - 这条闭包来自 P1：`variable / selector / parameterized frame` 语义补齐。
   - 修复方向不是 hover 注入，不是 press-time 强制刷新，也不是当前游戏控件名特化。

3. P1.5 SYSTEM 设置持久化写回已闭合。
   - `diag_config_write_readback.js --live-motion-probe` 已验证自然点击 `tg_未読スキップ` 后，`kag.allskip` 与 `scflags.allskip` 从 `0` 变为 `1`。
   - 写盘已收敛到 SDL3 风格的 `TVPRequestSaveSystemVariables()` / `TVPFlushPendingSystemVariablesSave()` / `TVPDoSaveSystemVariables()` 入口。
   - 点击路径只改 runtime/TJS 变量并 request pending save；真正 `kag.saveSystemVariables()` / `Dictionary.saveStruct` 写盘只由统一 flush 点触发。
   - WASM 侧 `syncfs(false)` 走页面 `__krkrRequestSavedataSync()` 队列，支持去重、短延迟、request/start/finish 日志和 `.ksd` size/hash 观测。
   - 引擎不从浏览器主线程 JS callback 直接回调 wasm 函数；页面队列 finish 只递增完成计数，pthread run loop 轮询后调用 `FinishedSyncSavedata()`。
   - 诊断默认不强制 `syncfs(false)`；当前通过的是自然写盘/自然 flush 路径。
   - reload 后设置值仍保持为 `1`，证明 IDBFS overlay 落盘和读回成立。
   - 启动期 `MainWindow.saveSystemVariables()` 已单独处理：如果 `datasc.ksd` / `datasu.ksd` 已从 overlay 读到，初始无条件保存会被 `startup-direct-suppressed` 丢弃，不再把已读设置重写回旧值。

4. P3 SYSTEM/config 控件覆盖已闭合。
   - `diag_system_menu.js --scenario=system` 已通过，`blockingOk=true`。
   - 覆盖 9 个 SYSTEM/config probes：两个 toggle、两个 slider drag、display/sound tab、back/title/reset。
   - toggle 会根据当前 `kag/scflags` 值动态点击相反侧；slider 通过按住鼠标时的 mousemove 完成 drag。
   - Web 仍保持 click-first/mobile-first：不恢复 passive hover 或 continuous mousemove，只允许 held-button mousemove 支持拖拽。

5. 持久化设置后刷新进入主流程卡死已闭合。
   - 用户手动验收确认：修改 SYSTEM 设置并持久化后，刷新再进入游戏不再卡死。
   - 该问题不是 `.ksd` 读取或 IDBFS overlay 恢复失败。卡死轮日志已经证明 overlay 中的 `datasc.ksd` 被读回，且字段包含持久化后的 `enterSkipOnReadedLabel => 1`、`afterskip => 1`；seed 对已有 `.ksd` 执行 `keep-existing`，启动期直接保存也被 `startup-direct-suppressed` 抑制。
   - 持久化是触发条件：读回的新设置改变 skip/auto/startup 时序，使启动 logo/motion 路径更容易触发 `Motion.ResourceManager.load()` 的热路径问题。
   - 旧断点停在 `[EMOTE-RESOURCE] load parse-done path=yuzulogo.psb parsed=1 motions=1 layouts=5`，没有进入后续 `GFX-LOAD TVPLoadGraphic PSB file: yuzulogo.psb`。
   - 修复为：`ResourceManager.load()` 返回轻量 runtime root/metadata，不再在 hot path 构造 `rendererPrep` 或 `motions` 诊断数组；完整诊断仍走 `getResourceDump()`。

当前仍然需要继续验证或推进的问题：

- SAVE/LOAD/SYSTEM 性能：功能可用，2026-05-17 已从“日志瘦身”推进到真实 hot path 计时和两处运行时优化。已闭合：默认 L1 日志降噪、layout merge 本地索引、layout probe resource 全量拷贝规避、LOAD 页面 `syncTime=1000` 导致的约 20 秒不可交互空档。仍需观察/推进：`save_ui.psb` / `config.psb` 是否还有重复冷 parse、重复 `TVPLoadGraphic`、slot 缩略图/目录扫描/IDBFS 相关卡顿。
- 启动 logo 点击跳过：`yuzulogo.psb` / `m2logo.psb` motion 当前可以播放并自然结束，但 WASM 路径下点击不能像 Android 模拟器那样立即结束。当前判断是 `[ev storage=*.psb]` / `[waitmovie]` 的 motion event bridge 缺少 click-to-stop / click-to-finish 接线；不要和 LOAD `syncTime=1000` input-ready 修复混为一个根因。
- SKIP 图标生命周期：skip 有实际效果，但右上角 skip 图标动画/退出后的关闭仍需独立确认。
- 更广 SDL3 语义等同：回到 engine 文档的 P2 object graph / attach file、P4 timeline、P5 renderMethod 路线。

## 已闭合链路

### Savedata Overlay

位置：`web-krkr/index.html::runWithXP3()`

当前语义：

- `gameRoot` 是只读游戏入口文件夹，里面可以有 `data.xp3` 和 `savedata/`。
- `/libsdl/krkrsdl2` 是可写 IDBFS overlay。
- 启动后先 `FS.syncfs(true)` 恢复 overlay。
- 再从 `gameRoot/savedata/` 做 non-overwrite seed。
- seed 缺失或 `.ksd` 缺失时，调用游戏脚本创建格式正确的系统变量文件。

验证：

```bash
node --check /Users/xiabin/my_work1/web-krkr/diag_savedata_overlay.js
node --check /Users/xiabin/my_work1/web-krkr/diag_suite.js
git -C /Users/xiabin/my_work1/web-krkr diff --check
git -C /Users/xiabin/my_work1/krkrsdl2 diff --check
node /Users/xiabin/my_work1/web-krkr/diag_savedata_overlay.js
```

已得到：

```text
SUCCESS savedata overlay seed/create diagnostic passed
/tmp/krkr-savedata-overlay-summary.json
```

### P1 Motion Variable Closure

位置：

- `krkrsdl2/src/plugins/emoteplayer/emoteplayer_runtime.inc`
- `krkrsdl2/src/plugins/emoteplayer/motion_layout_runtime.inc`

当前语义：

```text
MotionButton / MotionValue
  -> updateData(newvalue)
    -> setVariable(varname, newvalue)
      -> mplayer.setVariable("tg_*/state", value)
        -> runtime variableValues
          -> nested child motion local "state"
            -> parameterTick
              -> selected frame/layout
                -> runtime draw resource rebuild
                  -> UI visible state writes back
```

关键点：

- TJS 传入 key 与 PSB 解析 key 统一到 UTF-8 canonical key。
- selector effective variables 保留原始 selector key，同时展开 option labels。
- nested child motion 映射时优先 scoped/object key，避免泛名 `state` 串台。
- parameterized frame selection 能从 local/scoped/object 候选解析出 tick。
- `setVariable()` 会 invalidate runtime layout/draw cache。

用户手动回归：

- SYSTEM 页面点击“未读跳过”“已读自动跳过”。
- UI 已出现正确即时反馈。
- P1 作为当前 SYSTEM UI 红点已通过。

### P1.5 System Variable Persistence

位置：

- `krkrsdl2/external/krkrz/base/EventIntf.cpp`
- `krkrsdl2/external/krkrz/base/ScriptMgnIntf.cpp`
- `krkrsdl2/src/core/environ/sdl2/Application.cpp`
- `web-krkr/index.html`
- `web-krkr/diag_config_write_readback.js`

当前语义：

```text
MotionValue click
  -> game/TJS config value changes
  -> Scripts.requestSystemVariablesSave(source)
  -> TVPRequestSaveSystemVariables(source)
  -> run-loop TVPFlushPendingSystemVariablesSave()
  -> TVPDoSaveSystemVariables()
  -> kag.saveSystemVariables()
  -> Dictionary.saveStruct writes datasc.ksd/datasu.ksd
  -> page queued __krkrRequestSavedataSync() -> FS.syncfs(false)
  -> reload reads persisted values from IDBFS overlay
```

关键点：

- 写入仍由游戏脚本生成 `.ksd` 格式，Web JS 不手写 `datasc.ksd` / `datasu.ksd`。
- `MotionValue`、native `MenuItem.fireClick`、stub `MenuItem.click` 只 request save，不直接同步 `saveSystemVariables()`。
- `TVPDoSaveSystemVariables()` 通过 native flag 进入真正 `kag.saveSystemVariables()`，避免脚本层 wrapper 递归。
- pending save 在 run loop 中 debounce flush，合并短时间内多个 request。
- 诊断根据当前 runtime 值动态选择 toggle 的相反侧，避免固定坐标点到当前已选状态。
- `saveSystemVariables()` 和 IDBFS flush 是持久化闭包，不是当帧 UI 写回的前置条件。
- reload 启动期间游戏可能按已读出的 runtime 值再次重写 `.ksd`，所以文件 hash 不一定与 after-ui 完全相同；判定以 runtime 值和 `.ksd` 字段语义保持为准。
- 2026-05-17 本轮修正后，已读到已有 `.ksd` 的启动期 `MainWindow.saveSystemVariables()` 不再无条件重写；日志应出现 `stage=initial ... skipped=1` 与 `stage=startup-direct-suppressed`，而不是启动期 `before-sc` / `before-su` 写入。
- WASM flush 必须经主线程 IDBFS hook。旧的 pthread worker 内 `FS.syncfs(false)` 会产生日志成功但刷新后未必进入 IndexedDB 的误判风险。
- 页面 `__krkrRequestSavedataSync()` 队列必须把 pending/current callbacks 分开。flush 启动时把 pending callback/source 移入 current，finish 只完成 current；否则 flush 期间追加的新 request 会被上一轮 finish 错误消费。
- 引擎侧 `Application.cpp` 通过 `finish: markFinished` 把页面队列完成信号写入 `globalThis.__krkrEngineSavedataSyncFinishedCount`，pthread run loop 轮询后打出 `[IDBFS-SYNC] finish`。不要恢复旧的 `Module._emscripten_syncfs_is_finished()` 直接回调。

验证：

```bash
cd /Users/xiabin/my_work1/web-krkr
: > /tmp/web-krkr-krkr.log
: > /tmp/web-krkr-clicks.log
rm -f /tmp/krkr-config-write-readback-summary.json
node diag_config_write_readback.js --live-motion-probe
```

已得到：

```text
SUCCESS config write readback survey passed
/tmp/krkr-config-write-readback-summary.json
```

关键证据：

- 选中控件：`tg_未読スキップ`。
- 点击点：`config_toggle_tg_未読スキップ_on`，坐标 `(328,234)`。
- runtime 值：`kag.allskip: 0 -> 1`，`scflags.allskip: 0 -> 1`。
- 变更文件：`/libsdl/krkrsdl2/datasc.ksd`、`/libsdl/krkrsdl2/datasu.ksd`。
- 点击后日志有 `[SYSVAR-SAVE] request source=MotionValue...`、`flush reason=run-loop`、`source=TVPDoSaveSystemVariables begin`、`stage=before-sc/after-sc/before-su/after-su`。
- `.ksd` close 后日志有 `[IDBFS-SYNC] request-source=LocalFileStream path=/libsdl/krkrsdl2/datasc.ksd` / `datasu.ksd`，随后页面 `[KRKR-SAVEDATA] syncfs-false request/start/finish` 和引擎 `[IDBFS-SYNC] js-finish ok`、`finish` 闭合。
- reload 启动时 `after-syncfs-true-before-seed` 已看到 overlay 中 `datasc.ksd` 为新写出的文本 `Dictionary.saveStruct` 形态，seed 对其执行 `keep-existing`，没有覆盖回随包旧值。
- reload 后 `kag.allskip` / `scflags.allskip` 仍为 `1`，`persistedAfterReload=true`。
- 本次 summary：`ok=true`，`sync.forcedBeforeReload=false`，`checks.critical.persistedAfterReload=true`，`checks.critical.changedByUi=true`。

2026-05-17 备注：

- 首次修复后的干净通过日志位于 `/tmp/web-krkr-krkr.log` 的同轮成功段；summary 曾显示 `ok=true`、`persistedAfterReload=true`、`selectedKag allskip 0 -> 1`、after reload 仍为 `1`。
- 后续重复跑诊断时遇到过配置页加载阶段 `PAGE_ERROR function signature mismatch`，导致 toggle 未触发；本轮最终修正后复跑未再出现该错误，完整诊断通过。这类抖动若再出现，应按 config/motion 或 wasm 动态链接侧独立排查，不要用它回滚 pending-save/IDBFS 主线程 flush 语义。
- 随后用户手动验收通过：设置持久化后刷新进入主流程不再卡死。最终定位不是 `.ksd` 读写失败，而是持久化读回后的启动时序触发了 `ResourceManager.load()` 返回对象过重的问题；runtime 已把 `load()` 热路径收窄为轻量 root/metadata，`rendererPrep`、完整 motion/layout dump 等重型诊断只保留在 `getResourceDump()`。

### Refresh After Persistence Freeze

状态：已闭合，用户手动验收通过。

现象：

- 修改 SYSTEM 设置后刷新，曾出现进入游戏主流程卡死。
- 删除网页缓存后可恢复，说明与持久化 profile 内容有关，但不等于 `.ksd` 写坏或读不到。

排查结论：

- 卡死轮日志证明 `datasc.ksd` 已从 IDBFS overlay 读回，size 约 `6694`，字段包含 `enterSkipOnReadedLabel => 1`、`afterskip => 1`。
- seed 阶段对已有 overlay 文件执行 `keep-existing`，没有用随包 `savedata/` 覆盖。
- 启动期直接保存被 `startup-direct-suppressed` 抑制，没有把读回值重写回旧值。
- 卡死断点停在 motion 资源加载：`[EMOTE-RESOURCE] load parse-done path=yuzulogo.psb parsed=1 motions=1 layouts=5` 之后，未到下一条 `GFX-LOAD TVPLoadGraphic PSB file: yuzulogo.psb`。
- Chrome sample 显示主要 CPU 消耗在 WASM worker，而不是浏览器主线程同步 IDBFS。

修复语义：

- `ResourceManager.load()` 是启动 logo/title/motion 的 runtime hot path，不能顺手构造完整诊断对象。
- 现在 `load()` 只返回运行所需的轻量 root/metadata。
- `rendererPrep`、完整 motion list、layout/render dump 等重型诊断继续由 `getResourceDump()` 提供。
- 这更接近 SDL3 `ResourceManager::load()` 返回资源 root 的语义，也避免真实包体启动路径因诊断构造而卡死。

验收：

- 用户手动确认：修改 SYSTEM 设置并持久化后，刷新再进入游戏不再卡死。
- 因此“持久化后刷新卡死”当前作为已闭合问题处理；后续若再复现，应先看是否停在新的 motion/runtime 日志断点，而不是默认回退到 savedata overlay 读写链路。

### P3 System Config Controls

位置：

- `krkrsdl2/src/core/sdl2/SDLApplication.cpp`
- `krkrsdl2/src/plugins/emoteplayer/emoteplayer_registration.inc`
- `krkrsdl2/src/plugins/emoteplayer/emoteplayer_runtime.inc`
- `krkrsdl2/src/plugins/emoteplayer/motion_front_hit.inc`
- `web-krkr/diag_system_menu.js`

当前语义：

- SYSTEM/config 控件命中基于当前帧 front resolve / LayerGetter / descendant layout，不靠 hover 修 UI。
- Web input 保持 click-first；普通 mousemove 仍被抑制。
- slider 需要的拖拽通过 held-button mousemove 转发，mousedown 之后 buttons 非 0 的移动可以进入 SDL/TJS。
- SYSTEM/config probe 默认 dry-run，避免 tab/back/title/reset 或 slider 直接提交破坏性状态。

验证：

```bash
cd /Users/xiabin/my_work1/web-krkr
: > /tmp/web-krkr-krkr.log
: > /tmp/web-krkr-clicks.log
rm -f /tmp/krkr-system-menu-summary.json
node diag_system_menu.js --scenario=system
```

已得到：

```text
SUCCESS system menu survey passed
/tmp/krkr-system-menu-summary.json
```

关键证据：

- `ok=true`，`blockingOk=true`。
- 唯一 warning 是 `quickMenuDown=false`，当前为非阻塞项。
- 9 个 probes 均有 live front-resolve 命中和 action 相关性：toggle unread/read、text-speed slider、auto-speed slider、display tab、sound tab、back、title、reset。
- toggle probes 产生 `MOTION-ACTION-DRYRUN kind=value`，并根据当前 `kag.allskip` / `kag.enterSkipOnReadedLabel` 动态选择目标侧。
- slider probes 产生 `MOTION-ACTION-DRYRUN kind=value`，日志包含 `drag=1`，说明 held-button mousemove 链路工作。

## 不要回头的路径

这些方向已被否定或已闭合，下一轮不要再作为根因入口：

- 不要把 SYSTEM 设置 UI 不反馈继续归因于启动时没读到 `.ksd`。seed/read 已闭合。
- 不要把“持久化后刷新卡死”继续归因于 `.ksd` 读写失败，除非新日志明确显示 overlay 未读回或字段语义丢失；本轮已证明持久化可以只是触发条件，实际断点在 motion hot path。
- 不要在 `onMouseDown()` 里主动调用 `checkMouseMove(x, y)`。这会把 click 变成 click+hover/focus，违反当前 Web click-first/mobile-first 输入模型。
- 不要在 `button.onPress()` 后按 `varname` 直接强制 `update(0,0,1,1)`。这会制造假 UI 闭包，掩盖 runtime 变量语义。
- 不要把 `bt_start` 空 storage 改写成 `title.ks`。这是包体特化。
- 不要通过“点击菜单父区域空白处时吃掉正文推进”来掩盖按钮命中问题；原版允许点空白区域推进正文。
- 不要由 Web JS 手写 `.ksd` 二进制格式；格式由游戏脚本 `Dictionary.saveStruct` 生成。

## 下一步建议

### 独立性能线：SAVE/LOAD/SYSTEM 卡顿

目标：功能正确后再看性能，不和 SYSTEM UI 语义混在一起。

2026-05-17 已完成进度：

- 默认 `loglevel=1` 启动路径已把 motion/PSB/VFS/XP3/KAG/AutoPath/debug 成功路径日志下沉到 L2/L3。
- `TVPAddLog()` 默认不再转发到 browser console；`TVPAddImportantLog()` 和真正异常仍可见。
- `AutoPath checking`、`[DEBUG]`、`REGISTER_OBJECT`、`[PLUGIN-*]`、`[KRKR-SAVEDATA]`、`[KRKR-LAUNCH]`、`[IDBFS-SYNC]`、`[SYSVAR-SAVE]`、`[GFX-LOAD]`、`[EMOTE-RESOURCE]`、`[KAG-MOTION-EV]`、`[PSB-GFX]` 成功/诊断路径默认不输出。
- 旧浏览器 localStorage 诊断开关如 `krkr_motion_trace`、`krkr_motion_click_burst_trace`、`krkr_click_trace`、`krkr_psb_dump` 现在也受 `loglevel>=2` 总闸约束，避免历史调试状态污染默认体验。
- 自动回归：`node diag_title_click.js` 通过，`node diag_system_menu.js --scenario=system` 通过，`node --check diag_title_click.js diag_system_menu.js diag_config_write_readback.js diag_savedata_overlay.js` 通过。
- 默认 L1 25 秒采样 artifact：`/tmp/krkr-default-l1-sample.json`。
- 采样方式：打开默认 `http://127.0.0.1:8085/`，不带 `loglevel`，并故意把上述 localStorage 诊断开关设为 `1` 后 reload。
- 采样结果：console 总数 `15`，全部为浏览器自己的 wasm abort / missing resource 404；`importantCounts={}`，即 `HACK-P0`、`AutoPath checking`、`[DEBUG]`、plugin、savedata、motion、PSB、TJS throw 等项目级调试流均为 0。
- 为避免误判，日志驱动诊断脚本仍显式使用 `?loglevel=2`；手动体验默认入口保持 L1。
- 已加入耗时日志，覆盖 `emote.psb.read`、`emote.psb.parse`、`emote.layout.build`、`emote.resource.load`、`psb.gfx.load`、`gfx.load` 等真实热路径，用来区分 console 噪声、PSB 解析、layout 构建、静态图加载和资源加载各自耗时。
- `layout merge` 已加本地索引：同一轮 layout 构建中先用 object/path/state 等局部索引查找待合并目标，避免每次 merge 都扫已有 layout 列表；性能日志现在输出 `merge_scan_steps`、`index_hit`、`index_miss` 等字段，便于确认是否回退到线性扫描。
- `probe resource` 已避免全量拷贝：layout probe 现在通过轻量 `MotionInitLayoutProbeResource()` 初始化所需索引/引用，避免为了 probe 重复复制完整 `MotionResource` 的 layouts/render items 大对象；性能日志保留 `probe_copied_layouts`、`probe_copied_bytes`、`probe_copy_ms`，用于确认拷贝成本是否真正降下来。

本轮从 L2 回归日志观察到的真实性能候选和已处理结果：

- 点击 SYSTEM 后，`config.psb` 从 `load parse-begin` 到 `parse-done` 约 8 秒，说明卡顿不只是 console 输出，PSB 解析/对象构建本身是 hot path 候选。
- 进入 CONFIG_TEXT 后出现多次 `GFX-LOAD TVPLoadGraphic PSB file: config.psb`，后续要确认是否重复静态合成、重复 draw cache rebuild 或缺少 resource/render cache。
- SAVE/LOAD 同类看 `save_ui.psb`：parse / layout build / static graphics load 已有耗时点；slot 缩略图、目录扫描、IDBFS 写入若仍慢，需要继续补针对性耗时点。
- LOAD 页面从显示到 slot 可交互的约 20 秒空档已定位并修复，详见下一节。

### LOAD Slot Input-Ready Gap

状态：已闭合，作为 SAVE/LOAD 性能线的一部分记录。

现象：

- 点击 LOAD 后页面显示和数据加载已经明显变快。
- 但 slot 可点击/可交互仍比页面出现晚约 20 秒，表现为页面看起来已经出来了，却暂时点不动。

根因：

- `save_ui.psb` 的 `LOAD/show` motion 元数据里，`lastTime=30`、`selfSyncTime=28`，但 `syncTime=1000`。
- 当前 `Motion.Player` 过去把 `syncTime` 当作非 loop motion 的 playback end。
- 游戏脚本 `AnimKAGLayer.motionLock` 又以 `mplayer.playing` 判断是否锁输入。
- 默认 speed 约为 `20`，所以 `syncTime=1000` 会让 `playing=true` 保持约 20 秒；视觉上页面已经静止，但脚本层仍认为 motion 正在播放，从而继续锁住 slot 输入。

syncTime 语义与 SDL3 对照：

- `syncTime=1000` 不是 WASM runtime 写死的，也不是 TJS 临时算出来的，而是 `save_ui.psb` motion 解析和嵌套 motion 传播后的结果。
- 当前 krkrsdl2 parser 在 `motion_psb_parse.inc::MotionReadMotion()` 中先读 `lastTime`，再扫描本 motion frame 得到 `selfSyncTime`，然后直接设 `syncTime=max(lastTime,selfSyncTime)`；随后 `MotionResolveNestedSyncTimes()` 会把引用到的子 motion `syncTime` 继续向父级取 max。
- 本地 krkrsdl3 语义不是完全同一写法：`lastTime` 单独读；`selfSyncTime` 是扫描本 motion 自己有 content 的 frame；`syncTime` 后续通过递归扫描 motion 图里实际 content frame 和引用 motion 得到。
- 因此从“贴 SDL3”角度看，krkrsdl2 里 `syncTime=max(lastTime,selfSyncTime)` 有语义风险，后续应考虑收窄为更接近 SDL3 的递归 content-frame sync 计算，至少不要无条件把声明性的 `lastTime` 并入 motion `syncTime`。
- 但本次 LOAD 的 20 秒空档不能只归因于这句。`LOAD/show` 自己很短，长尾来自引用链中某个更长的 child/background/placeholder motion 把父级 `syncTime` 顶到 1000；这类递归同步长度在 SDL3 中也可能存在。
- SDL3 自身也暗示了时间语义分层：播放器对 motion 结束可看 `syncTime`，但节点实际推进会 clamp 到 `selfSyncTime`，超过本 motion 可见内容后停在最终状态。也就是说，`syncTime` 更像 motion 图同步尾巴，不必然等于 UI 可以交互的时间。
- 后续若继续收敛，应加一个诊断把 `syncTime=1000` 的来源链打印出来：记录父 motion、引用到的 child motion、贡献的 frame time/source，再决定 parser 是否要改，而不是直接全局缩短 `syncTime`。

修复语义：

- 对带 interactive layouts 的非 loop motion，引擎现在计算 input-ready 时间：优先用 `lastTime` / `selfSyncTime` 这类实际交互完成点，而不是盲目等 `syncTime`。
- 到达 input-ready 后调用轻量释放路径：把 `playing=false` 交还给游戏脚本，让 `motionLock` 解锁；同时保留 `animating/allplaying` 和最终帧状态，避免视觉层突然消失或倒退。
- 该策略只针对 interactive motion 的输入解锁，不等价于把所有 motion 的 `syncTime` 全局缩短。

验证证据：

```text
save_ui.psb LOAD/show isolated probe:
initial=playing:1, tick:+0.0
after500=playing:1, tick:25
after650=playing:0, tick:30

[EMOTE-PROGRESS] input-ready-release storage=save_ui.psb chara=LOAD motion=show tick=30.0 ready=30.0 duration=1000.0 last=30.0 selfSync=28.0
```

初步方向：

- 继续确认 `config.psb` / `save_ui.psb` 是否每次打开都重新 parse、重新 `TVPLoadGraphic` 或反复 clear/unload cache。
- 保存/读取 slot 时是否有可缓存的目录扫描。
- slot 缩略图是否重复解码或重复重算。
- XP3 / IDBFS 写入是否在主线程长时间同步。
- `syncfs(false)` 是否过于频繁或被同步等待。

### Logo Motion Click-Skip Gap

状态：未闭合；已降级为 motion/wait 待做项，不再作为当前下一刀。当前下一步以 `/Users/xiabin/my_work1/krkrsdl2/PORTING_STRATEGY_ENGINE.md`、`/Users/xiabin/my_work1/krkrsdl2/WEBGL_RENDERER_PLAN_2026-05-18.md` 和 `/Users/xiabin/my_work1/web-krkr/PORTING_STRATEGY_WEB.md` 中的 WebGL renderer 主线为准。

现象：

- Android 模拟器中启动阶段两个 logo motion 可以通过直接点击提前结束。
- 当前 SDL2/WASM 路径中，`yuzulogo.psb` / `m2logo.psb` 可以播放，`waitmovie` 也会自然释放，但点击不会立即跳过。

当前判断：

- logo path 不是 SAVE/LOAD 这种 UI motion。它由 KAGParser/KAGParserEx 拦截 `[ev storage=*.psb]`，通过 `__krkrMotionEventBridge` 创建并驱动同一个 C++ Motion runtime 暴露出来的 `Motion.ResourceManager` / `Motion.Player`。
- 随后的 `[waitmovie]` 不再直接交给游戏脚本自己的 conductor click handler，而是由 parser 反复调用 `__krkrMotionEventShouldWait()`；如果 bridge state 仍在 playing，就继续吐 synthetic wait tag。
- Native/Android 侧游戏脚本 `MainWindow.tjs::waitLayerMotion()` 会注册 `click` handler，并在点击时调用 `target.stopMotion()`。
- 当前 WASM bridge 没有把用户点击接到 `player.stop()` 或 `__krkrMotionEventFinish(..., "click-skip")`，所以点击只进入普通输入流，不能结束这段 motion-event wait。

已观察证据：

```text
yuzulogo.psb: waitmovie armed at +13.02s; click at +14.34s; still blocking count=30/60/90; released naturally at +17.85s.
m2logo.psb: waitmovie armed at +17.91s; click at +18.54s; released naturally at +19.74s.
```

待做方向：

- 在 motion event bridge 等待态上做窄修：当 `global.__krkrMotionEventState.waiting=true` 且当前 state active 时，用户 click 调用 `player.stop()` 并 finish 当前 bridge state。
- 该修复应只作用于 `[ev storage=*.psb]` / `[waitmovie]` 的 logo motion-event wait，不要扩散成所有 UI motion 的通用点击停止，否则可能破坏 SAVE/LOAD/SYSTEM 页面本身的按钮交互。

### 独立状态线：SKIP 图标

目标：确认 skip 进入、动画、退出、隐藏四段状态。

已知现象：

- skip 功能有效。
- 右上角 skip 图标出现。
- 图标动画/退出后的关闭曾有异常，需要重新用当前 P1 后版本确认。

## 当前顺序归一

本文只保留 SYSTEM/menu handoff 的事实和待做项，不再承担“下一步推荐顺序”的职责。

当前统一顺序以两份 strategy 为准：

- `/Users/xiabin/my_work1/krkrsdl2/PORTING_STRATEGY_ENGINE.md`
- `/Users/xiabin/my_work1/web-krkr/PORTING_STRATEGY_WEB.md`

截至 2026-05-18，FFmpeg 静态链接、media inventory、KRKR Storage / XP3 -> FFmpeg `AVIOContext`、direct `WaveSoundBuffer` audio phase3B、direct `VideoOverlay` movie A/V phase4 已完成；用户手动验收确认 EXTRA -> movie 第一个解锁 movie 可见、有声、点击可停止返回。当前统一顺序已切到 **WebGL renderer 接入**：

1. CPU-IR 保留为第二语义、fallback 和回归对照；
2. 新增 WebGL backend 开关，优先打通 sourceKey -> texture registry -> ordered draw pass；
3. 产出同一场景 CPU-IR / WebGL 双截图，以及 texture-missing / unsupported-command / fallback reason artifact；
4. WebGL 失败必须可观测或回落 CPU-IR，不能 silent black screen。

本 handoff 中仍未闭合的主流程 audio survey、media wait reason、AlphaMovie/AMV、longrun、logo click-skip、SKIP 图标、QuickMenu 截图固化、SAVE/LOAD/SYSTEM 性能、motion SDL3 语义等同，均保留为待做或待优化项，不排在 WebGL 主线之前。
