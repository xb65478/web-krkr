# web-krkr 当前状态

文档标志位：`CURRENT_SNAPSHOT_WEB`
文档类型：旧主线冻结事实快照，不是未来路线。
权威规则：本文记录 web-krkr 冻结前浏览器宿主、诊断入口和可见状态；新主线验收策略见 `/Users/xiabin/my_work1/kirikiroid2-web/PORTING_STRATEGY_WEB.md`；旧引擎冻结事实见 `/Users/xiabin/my_work1/krkrsdl2/PROJECT_CONTEXT_ENGINE.md`。
更新日期：2026-05-24

## 2026-05-24 主线冻结

`/Users/xiabin/my_work1/web-krkr` 从 2026-05-24 起冻结为旧线浏览器参考仓库，不再继续承担新的 renderer / compatibility feature 实现。后续推进主线切到 `/Users/xiabin/my_work1/kirikiroid2-web`。

本仓库继续保留：

- `server.js` 的 COOP/COEP、Range、directory listing、no-store、日志端点实现经验；
- DRACU-RIOT! 包体、旧线诊断脚本、survey、截图 artifact 和日志；
- save/load/config/menu survey ladder；
- click-first/mobile-first 浏览器输入契约；
- 截图 artifact + 人工/多模态视觉验收契约。

后续不要把本仓库的 WebGL renderer 或新兼容性补丁当成实施主线；需要迁移和验证的能力应落到 `/Users/xiabin/my_work1/kirikiroid2-web`。

## 本仓库职责

`/Users/xiabin/my_work1/web-krkr` 是浏览器侧宿主：

- 提供静态 HTTP 服务（`server.js`，`http://127.0.0.1:8085/`）；
- 提供 COOP/COEP、Range、no-store cache、目录 listing 与 `__clicklog`；
- 加载 `krkrsdl2.js` / `krkrsdl2.wasm`；
- 挂载当前主样本 `DRACU-RIOT!`；
- 提供诊断脚本、截图/日志 artifact、视觉验收现场。

不负责引擎源码、插件实现或 WASM 构建逻辑。

## 当前可见状态

- 自然启动两段 logo motion 可见，能进入标题页；本轮已修掉 yuzu/M2 播放前后的错误静态帧。
- 标题 motion 图元会自主出现，不需要先点击；`Start` 可进入游戏主流程。
- 正文主流程 `mono_loop.psb` 栏杆循环动画已手动验收通过；当前同步的 wasm 已修正 `Motion.Player.speed=1.0` 的播放倍率解释。
- 正文首句 `知らない風景が、車窓から流れていく。` 可见。
- 正文角色立绘可见；2026-05-13 AutoPath sibling archive 修复后，`fgimage.xp3>直太/`、`直太a_info.txt`、`直太a_*` 加载链已通。
- SAVE / LOAD / SYSTEM 三菜单可开闭，存档/读档/配置写出相关 survey 已通过。
- Browser savedata 采用 read-only game folder seed + writable IDBFS overlay：启动时仅把当前游戏文件夹 `savedata/` 中已有文件 non-overwrite 导入 `/libsdl/krkrsdl2`；若没有随包 seed，运行后由游戏自己的 `kag.saveSystemVariables()` / `Dictionary.saveStruct` 创建 `.ksd`，不由 JS 手写格式。
- Canvas backing 为 `1280x720`，CSS 等比居中缩放；点击诊断记录 page/canvas/SDL/KRKR 坐标。
- Browser/WASM input is click-first: continuous mouse hover/move is intentionally swallowed before KRKR script delivery, while down/up/click still reach SDL/KRKR. This matches the mobile-first target and avoids QuickMenu hover storms.
- KAGParserEx 已静态集成，TJS class 名仍为 `"KAGParser"`。
- `?loglevel=1|2|3` 控制日志量，L2 足够做资源/立绘排查，L3 才是 firehose。
- Audio / Video 已跨过当前可玩性里程碑：media inventory、FFmpeg probe / AVIO、direct `WaveSoundBuffer` audio phase3B、direct `VideoOverlay` movie A/V phase4 验收已完成；用户手动验收确认 EXTRA -> movie 第一个解锁 movie 可见、有声、点击可停止返回。冻结前推进主线曾切到 WebGL renderer 接入；冻结后该路线只作为旧线参考。浏览器原生 codec 探针只作对照。

## 冻结前已知红点

| 现象 | 当前判断 | 对应路线 |
|---|---|---|
| WebGL renderer 尚未接入 | CPU-IR 当前能支撑主样本可见路径，但 WebGL texture registry、sourceKey -> texture、blend/mask/stencil/z/order 还未建立。 | 冻结前旧线主线 |
| 主流程 audio/video 剩余语义 | Direct `WaveSoundBuffer` 已通过真实 BGM/voice phase3B。Direct `VideoOverlay` movie A/V phase4 已通过 `mono_loop.wmv` 与 `OP_low.wmv` diagnostics；手动 EXTRA -> movie 已确认可见、有声、点击返回。 | 待做：主流程 BGM/SE/voice survey + wait/skip/longrun |
| `diag_system_click.js` 当前红 | 用户手动验收底部菜单基本可用时，优先按诊断校准和截图固化处理；runtime 改动后仍需回归。 | 待做 |
| 长流程稳定性未验证 | 需要 longrun 和参考视频/截图验收，audio/video 接入后再扩展摘要。 | 待做 |
| 当前宿主默认 DRACU | 还不是通用游戏入口。 | 待做 |

## 服务器与页面关键事实

- `server.js` 监听 `http://127.0.0.1:8085/`；
- Range / COOP / COEP / no-store cache / directory listing / `__clicklog` 是运行和诊断基础，不应随手删除；
- `index.html` 当前默认加载 DRACU-RIOT!；后续需要 manifest / URL 参数；
- `index.html` 的 savedata seed 可用 `?savedata_seed=0` / `?savedata_create=0` 诊断开关关闭；默认开启 seed 和缺失时的 TJS 创建保障。
- `audioutil.js`、`videoutil.js` 仍由 `index.html` 引用；direct audio 状态机已完成 phase3B，direct `VideoOverlay` movie A/V 状态机已完成 phase4；
- `motion_logo_showcase.html` / `index.html?motion_logo_showcase=1` 是 motion 视觉专用入口。

常用 motion showcase 参数：

```text
motion_logo_showcase=1
motion_logo_motion=back_white
motion_renderer_backend=cpu-ir
motion_tick=120
```

## 日志级别

| 级别 | 用途 |
|---|---|
| L1 默认 | 插件加载、错误、高层 KAG/TJS、关键 motion/log 事件 |
| L2 | 资源路径、AutoPath、`.stand/_info.txt`、scene/text 排查 |
| L3 | 高频 range/font/place/surface/event/hit-test/TJS firehose |

用法：

```text
http://localhost:8085/
http://localhost:8085/?loglevel=2
http://localhost:8085/?loglevel=3
http://localhost:8085/?krkr_loglevel=3
```

启动时 `[LOG] verbosity level set to L<N>` 表示已生效。

## 视觉参考素材

闭源 Android APK 行为参考：

- `/Users/xiabin/my_work1/web-krkr/闭源安卓运行 标题图.jpg`
- `/Users/xiabin/my_work1/web-krkr/闭源安卓运行 首次加载文字图.jpg`

仍需补 baseline：

- logo/title motion 关键帧；
- 正文 `mono_loop` 栏杆循环多帧截图；
- 正文角色立绘；
- MSGWIN / QuickMenu visible / hidden；
- SAVE / LOAD / SYSTEM 菜单；
- longrun 参考截图/视频和 audio 摘要。

## 当前 diag 脚本

低层 gate：

- `diag_visual_capture.js`
- `diag_title_click.js`
- `diag_title_no_system_bar.js`
- `diag_click_offset.js`
- `diag_psb_dump.js`
- `diag_progress_first_line.js`

中层/纵向 survey：

- `diag_ffmpeg_avio_probe.js`
- `diag_system_click.js`
- `diag_system_menu.js`
- `diag_storage_save.js`
- `diag_save_slot_write.js`
- `diag_load_slot_readback.js`
- `diag_save_slot_overwrite_readback.js`
- `diag_save_slots_isolation.js`
- `diag_qsave_qload_readback.js`
- `diag_save_slot_clear_readback.js`
- `diag_savedata_overlay.js`
- `diag_config_write_readback.js`

Motion / media / 观察：

- `diag_motion_state.js`
- `diag_logo_dynamic_draw.js`
- `probe_m4_trace.js`
- `probe_m2logo_psb.js`
- `diag_audio_state.js`
- `diag_video_wait.js`
- `diag_perf_story_step.js`
- `diag_blackscreen.js`

统一入口：

- `diag_suite.js`
- `diag_survey_common.js`

## 必读文档

- `/Users/xiabin/my_work1/web-krkr/SYSTEM_MENU_HANDOFF_2026-05-16.md` — 当前 System/Menu 手动验收、未提交 diff 与下一轮排查入口
- `/Users/xiabin/my_work1/web-krkr/PORTING_STRATEGY_WEB.md` — Web 验收路线
- `/Users/xiabin/my_work1/krkrsdl2/PROJECT_CONTEXT_ENGINE.md` — 引擎事实快照
- `/Users/xiabin/my_work1/krkrsdl2/PORTING_STRATEGY_ENGINE.md` — 引擎路线
- `/Users/xiabin/my_work1/krkrsdl2/WEBGL_RENDERER_PLAN_2026-05-18.md` — WebGL renderer 计划
- `/Users/xiabin/my_work1/krkrsdl2/STUB_HACK_AUDIT.md` — stub/hack 风险

## 本仓库关键路径

- `/Users/xiabin/my_work1/web-krkr/index.html`
- `/Users/xiabin/my_work1/web-krkr/server.js`
- `/Users/xiabin/my_work1/web-krkr/motion_logo_showcase.html`
- `/Users/xiabin/my_work1/web-krkr/DRACU-RIOT!`
- `/Users/xiabin/my_work1/web-krkr/krkrsdl2.js`
- `/Users/xiabin/my_work1/web-krkr/krkrsdl2.wasm`
- `/Users/xiabin/my_work1/web-krkr/diag_*.js`
- `/Users/xiabin/my_work1/web-krkr/probe_*.js`
