# web-krkr 验收与自动化推进方案

文档标志位：`STRATEGY_WEB`
文档类型：旧主线冻结前验收路线。
权威规则：本文只保留 web-krkr 冻结前验收策略和迁移参考；新主线验收以 `/Users/xiabin/my_work1/kirikiroid2-web/PORTING_STRATEGY_WEB.md` 为准；当前冻结事实以 `PROJECT_CONTEXT_WEB.md` 为准。
更新日期：2026-05-24

## 2026-05-24 路线冻结

`web-krkr` 不再作为未来 Web 兼容性推进主线。本文以下诊断脚本、artifact 约定、WebGL renderer 验收底座、audio/video 状态验收和 save/config survey 作为迁移资产保留。

新主线：

```text
/Users/xiabin/my_work1/kirikiroid2-web
```

第一阶段只验收 DRACU-RIOT! streamed XP3 闭环：`coi-server.py --xp3`、`?xp3=/data.xp3`、sibling manifest、Range/LRU/read hint、save space 和 logo/title/正文截图。旧线 `diag_*` 脚本可作为思路参考，但不要继续在 web-krkr 中扩展新功能。

## 角色定位

`web-krkr` 持有浏览器宿主、诊断脚本、截图/日志 artifact、media 能力探针和用户可见验收。引擎能否算“修好了”，最终要落在这里的浏览器行为、截图、声音/视频状态和日志 artifact 上。

本项目没有无人值守视觉验收场景。用户可见画面不再使用像素统计、颜色桶或 region hash 做脚本判定；gate 产出截图，视觉结论由人或多模态模型读取截图。结构日志只证明事件链路和状态语义，不能替代截图验收。

## 冻结前主线：WebGL Renderer 验收底座

引擎侧已完成 direct `WaveSoundBuffer` audio 阶段 3B，并完成 direct `VideoOverlay` movie A/V 阶段 4；用户手动验收确认 EXTRA -> movie 第一个解锁 movie 可见、有声、点击可停止返回。冻结前 Web 侧当前任务曾切到 WebGL renderer 验收：同一场景产出 CPU-IR 与 WebGL 两套截图、texture registry 摘要、texture-missing / unsupported-command 摘要，并确认 WebGL 失败时可回退 CPU-IR。浏览器原生 codec 探针只作为对照和降级信息，不再决定是否接 FFmpeg。

### 第 1 步：WebGL / CPU-IR 双后端截图

目标：证明 WebGL path 能在浏览器中显示同一场景，不黑屏，并且可与 CPU-IR 作为第二语义对照。

首批场景：

- logo/title motion；
- 正文 `mono_loop`；
- 正文角色立绘；
- SYSTEM/menu 局部；
- 失败时保存 texture-missing / unsupported-command 摘要。

建议新增或扩展 artifact：

```text
web-krkr/diag-results/<run-id>/webgl-cpu-ir/
  cpu-ir-title.png
  webgl-title.png
  cpu-ir-first-line.png
  webgl-first-line.png
  renderer-summary.json
  texture-registry.json
```

### 第 2 步：WebGL 状态探针

目标：Web 侧能明确看到 WebGL backend 是否启用、是否回退、为什么回退。

需要采集：

- WebGL context init / shader compile / context lost；
- renderer backend 当前值；
- command count；
- uploaded texture count；
- texture missing count 和 sourceKey 列表；
- unsupported command count 和原因；
- fallback reason。

建议新增：

```text
diag_webgl_renderer.js
```

### 第 3 步：WebGL 可见验收

验收方式仍遵循本项目规则：gate 产出截图，视觉结论由人或多模态模型读取截图。结构日志只证明状态链路，不替代视觉判断。

最低通过标准：

- WebGL path 能显示标题/正文场景，不黑屏；
- 没有 silent texture missing；
- CPU-IR fallback 可用且可观测；
- 标题 Start、正文首句、角色立绘不回退；
- 截图经人工或多模态验收确认主要视觉正确。

## 已完成主线：Audio / Video 验收底座

### media inventory

目标：回答 DRACU-RIOT! 当前包体到底包含什么媒体格式，脚本如何调用。

输出：

- 音频扩展、magic/header、样本路径、用途猜测（BGM / SE / voice）；
- 视频扩展、magic/header、样本路径、是否可能是 logo/OP/系统视频；
- KAG/TJS 中命中的 audio/video 调用点；
- 当前 wasm 运行中命中的 stub/no-op 日志。

建议 artifact：

```text
web-krkr/diag-results/<run-id>/media-inventory.json
web-krkr/diag-results/<run-id>/media-inventory.md
```

### FFmpeg probe / AVIO 验收

状态：已完成。

目标：证明 FFmpeg 可以通过 KRKR Storage / XP3 自定义 AVIO 读取真实包体媒体资源，并识别 stream / codec / duration。

探针内容：

- `avformat_open_input` 是否能打开 KRKR storage 路径；
- stream 数量、类型、codec id、duration、time base；
- audio sample format / sample rate / channels；
- video width / height / pixel format / frame rate；
- seek/read 是否通过自定义 AVIO 正常工作；
- 记录失败原因：storage open/read/seek、probe score、codec missing、format unsupported。

浏览器原生 `canPlayType()` / `decodeAudioData()` / `HTMLVideoElement` 探针可保留，但只作为对照信息，不作为路线门槛。

当前入口和 artifact：

```bash
cd /Users/xiabin/my_work1/web-krkr
node diag_ffmpeg_avio_probe.js
```

```text
/tmp/krkr-ffmpeg-avio-probe-summary.json
/Users/xiabin/my_work1/web-krkr/diag-results/ffmpeg-avio-phase2-2026-05-17T17-22-21-683Z/summary.json
```

通过样本：

- audio：`http://127.0.0.1:8085/DRACU-RIOT!/bgm.xp3>BGM01.ogg`，format=`ogg`，codec=`vorbis`，duration=`110.652s`，sampleRate=`44100`，channels=`2`，readCalls=`6`，seekCalls=`3`，readErrors=`0`，seekErrors=`0`。
- video：`http://127.0.0.1:8085/DRACU-RIOT!/video.xp3>mono_loop.wmv`，format=`asf`，video codec=`wmv3`，size=`1280x720`，fps=`30`，pixFmt=`yuv420p`，duration=`8.466s`，readCalls=`46`，readErrors=`0`，seekErrors=`0`。

后续保留：

| 工具 | 职责 |
|---|---|
| `tools/media_inventory.js` | 已用于阶段 0；后续按新包体扩展 inventory |
| `diag_ffmpeg_avio_probe.js` | 已用于阶段 2；后续保留为 FFmpeg / XP3 probe 回归 |
| `diag_audio_state.js` | 已升级为 phase3B：FFmpeg wave decode + OpenAL/WebAudio/KRKR 状态探针 |
| `diag_video_wait.js` | 已升级为 phase4：FFmpeg movie video + WMAPRO audio + KRKR layer/status 探针 |

### audio 状态验收

状态：direct `WaveSoundBuffer` phase3B 已完成。

目标：证明 FFmpeg 解码后的 PCM 能经 Web Audio 输出，并给 KRKR 提供可信状态，而不是只听到声音。

验收链：

```text
open -> decode/ready -> play -> running observable
loop -> loop observable
stop/end -> stopped observable
KRKR wait/end 语义不靠假成功
```

当前 artifact：

```text
/tmp/krkr-audio-state-summary.json
/Users/xiabin/my_work1/web-krkr/diag-results/audio-phase3-2026-05-18T07-15-30-145Z/summary.json
```

当前通过项：

- long BGM `bgm.xp3>BGM01.ogg`：open/play/progress/pause/resume/stop 均可观测；
- short voice `voice.xp3>azu/azu205_021.ogg`：natural end 后 `status=stop`；
- short voice loop：超过自然时长后仍 `status=play` 且 `looping=true`；
- FFmpeg wave render、OpenAL/WebAudio append/play、wasm pump 均有计数增长。

边界：

- 这不是听觉无人判定，而是结构状态和真实 queue 计数验收；可听体验仍建议人工浏览器确认。
- 这证明 direct TJS 创建 `WaveSoundBuffer` 的真实资源路径，不证明游戏主流程原脚本已自动播放 BGM/SE/voice。

artifact：

- console 状态摘要；
- FFmpeg probe/decode 摘要；
- KRKR/TJS 可见状态；
- 浏览器 AudioContext state；
- 若可行，采集短音频 event timeline，不要求无人听觉判定。

### video / movie audio 状态验收

状态：direct `VideoOverlay` movie A/V phase4 已完成；用户手动验收确认 EXTRA -> movie 第一个解锁 movie 可见、有声、点击可停止返回。

目标：证明 FFmpeg decode frame 和 movie audio 可以驱动 `VideoOverlay` 的 ready/play/frame/audio/complete 最小状态。

验收链：

```text
open -> loadedmetadata/ready -> play -> timeupdate/frameupdate -> ended/complete
movie audio stream -> PCM queued -> output started
stop/pause -> state observable
waitvideo/wm 后续不提前也不卡死
```

当前 artifact：

```text
/tmp/krkr-video-wait-summary.json
/Users/xiabin/my_work1/web-krkr/diag-results/video-phase4-2026-05-18T07-26-41-001Z/summary.json
/tmp/krkr-oplow-video-audio-summary.json
/Users/xiabin/my_work1/web-krkr/diag-results/video-phase4-oplow-2026-05-18T07-26-41-001Z/summary.json
```

当前通过项：

- `video.xp3>mono_loop.wmv`：真实 `wmv3` video + `wmapro` audio，frame/time 前进，自然结束可观测，movie audio queue/output 计数增长；
- `video.xp3>OP_low.wmv`：真实长 OP 类 `wmv3` video + `wmapro` audio，frame/time 前进，movie audio queue/output 计数增长，截图 `/tmp/krkr-oplow-video-audio-frame.png` 已写出；本轮不等待 98 秒自然结束。
- 手动路径：进入首页后点击 EXTRA -> movie -> 第一个解锁 movie，视频有画面、有声音，点击后停止并返回游戏界面。

artifact：

- FFmpeg probe/decode 摘要；
- KRKR/TJS `VideoOverlay` state timeline；
- movie audio stream / queue / output deltas；
- KRKR event/status；
- 首帧/中帧/结束帧截图；截图只作为人工或多模态视觉验收输入，不用像素统计替代视觉结论。

边界：

- direct `VideoOverlay` A/V 和 EXTRA -> movie 手动入口已可用。
- `waitvideo` / `wm` 的 natural ended、click-skip、stop/error reason 仍是待做。
- AlphaMovie/AMV、长流程 A/V drift、skip 后资源清理仍待做。

## 待做 / 待优化项

这些仍是后续工作，但不排在当前 WebGL 主线之前。

### 截图验收全面化

待做：

- yuzu/M2 logo motion 关键帧，确认没有播放前/播放后静态错误帧；
- 标题 motion 自主出现终态，不需要点击触发；
- 正文 `mono_loop` 栏杆循环多帧截图，确认不是静态帧，也不是过快跳变；
- 正文角色立绘出现；
- 正文首句文字；
- MSGWIN / QuickMenu visible / hidden；
- SAVE / LOAD / SYSTEM 菜单打开后。

归档建议：

```text
web-krkr/baseline/<game>/<scene>/<state>.png
web-krkr/diag-results/<run-id>/
```

待建通用工具：

| 工具 | 职责 |
|---|---|
| `tools/screenshot_review.js` | 汇总 gate 截图、状态日志和人工/多模态验收备注 |
| `tools/baseline_capture.js` | 辅助归档 Android APK 或手动浏览器参考图 |

### 长流程比对

待做 `diag_longrun.js`：

- 自动跑前 5-10 分钟正文；
- 每 N 秒截图 + 采集音频/视频/状态摘要；
- 与 Android APK 参考视频/截图做人工/多模态比对；
- 覆盖 BGM/SE/voice、视频 wait、转场、菜单返回、存档 reload。

### QuickMenu / MSGWIN 回归固化

状态：用户手动验收底部菜单基本可用；若 `diag_system_click.js` 仍红，优先怀疑诊断脚本等待条件或路径口径过时。

待做：

- `diag_system_click.js` 保存 QuickMenu / MSGWIN 截图；
- 校准真实 click-first 用户路径；
- 确认 `MotionButton -> SystemAction` 六按钮 action path；
- 如果手动绿、diag 红，先修诊断，不直接改 runtime。

### SAVE / LOAD / SYSTEM 性能观察

状态：功能可用；默认日志降噪、layout merge 本地索引、probe resource 轻量化、LOAD input-ready gap 已推进。

待观察：

- `save_ui.psb` / `config.psb` 是否还有重复冷 parse；
- 重复 `TVPLoadGraphic`；
- slot 缩略图、目录扫描、IDBFS 写入；
- audio/video 加入后是否带来新的长流程卡点。

仅在体感或 longrun 明显超阈值时继续深挖。

## diag 脚本职责

### 冻结前 WebGL

| 脚本 / 工具 | 职责 | 备注 |
|---|---|---|
| `diag_webgl_renderer.js` | 待新增；WebGL / CPU-IR 双截图、texture registry、fallback reason | 冻结前旧线主线 |
| `diag_visual_capture.js` | 基础绘制截图；需要支持 backend 参数对照 | 冻结前旧线主线 |
| `diag_logo_dynamic_draw.js` | motion showcase 截图；后续扩 WebGL 对照 | 冻结前旧线主线 |

### media 回归

| 脚本 / 工具 | 职责 | 备注 |
|---|---|---|
| `tools/media_inventory.js` | 扫描媒体格式、magic、样本路径 | 阶段 0 已完成，后续按新包体扩展 |
| `diag_audio_state.js` | direct `WaveSoundBuffer` phase3B 回归；后续可扩主流程 BGM/SE/voice 命中 survey | 待做 / 回归 |
| `diag_video_wait.js` | phase4 movie A/V 回归 | 待做 / 回归 |

### 低层 gate

| 脚本 | 职责 | 备注 |
|---|---|---|
| `diag_visual_capture.js` | 基础绘制截图 | 必跑 |
| `diag_title_click.js` | 标题 Start + 进入游戏路径 | 待补标题截图 artifact |
| `diag_title_no_system_bar.js` | 标题页不应出现正文 QuickMenu/system bar | gate suite 已引用，视觉结论看截图 |
| `diag_click_offset.js` | page/canvas/SDL/KRKR 坐标一致 | 必跑 |
| `diag_psb_dump.js` | PSB dump 面板 / chunk / composite | `--no-click` 常用 |
| `diag_progress_first_line.js` | 推进到正文首句 | 待补字体/正文截图 artifact |

### 中层 survey

| 脚本 | 职责 | 备注 |
|---|---|---|
| `diag_system_click.js` | QuickMenu/MSGWIN + 六按钮 action path | 待校准/截图固化 |
| `diag_system_menu.js` | SAVE / LOAD / SYSTEM 菜单生命周期 | 输出菜单截图 artifact |
| `diag_storage_save.js` | IDBFS/目录/mtime/size 基础写读 | structural |
| `diag_save_slot_write.js` | 单槽 SAVE 最小写入 | structural + artifact |
| `diag_load_slot_readback.js` | LOAD slot readback | structural + artifact |
| `diag_save_slot_overwrite_readback.js` | 同槽覆盖读回 | structural + artifact |
| `diag_save_slots_isolation.js` | 双槽隔离 | structural + artifact |
| `diag_qsave_qload_readback.js` | Q-SAVE/Q-LOAD | structural + artifact |
| `diag_save_slot_clear_readback.js` | 清除/删除读回 | structural + artifact |
| `diag_savedata_overlay.js` | game folder savedata seed + IDBFS overlay + missing-file creation | structural; uses `safeEvalStorage` to verify `.ksd` format |
| `diag_config_write_readback.js` | SYSTEM 设置写出/读回 | tail sentinel |

### Motion / observation

| 脚本 | 职责 |
|---|---|
| `diag_motion_state.js` | motion runtime 语义 survey；green 不等于视觉正确 |
| `diag_live_motion_sources.js` | 正文 `mono_loop` / QuickMenu motion source 状态和多帧截图 |
| `diag_logo_dynamic_draw.js` | motion showcase 截图、crop、`--m4` 语义回归 |
| `diag_perf_story_step.js` | 正文点击性能观察；聚合 PSB/resource miss-hit、present full-frame ratio、audio/savedata delta |
| `probe_m4_trace.js` | 捕获 `[M4-TRACE]` JSONL，供 engine trace diff |
| `probe_m2logo_psb.js` | 单 motion 全 console capture 和截图，debug 用 |
| `diag_blackscreen.js` | 长时间黑屏 / trap / network 观察 |

### 调度入口

| 脚本 | 职责 |
|---|---|
| `diag_suite.js` | gate / survey 调度和 artifact 收集 |
| `diag_survey_common.js` | Puppeteer / console / TJS helper |

## 当前命令

冻结前旧线命令：

```bash
node /Users/xiabin/my_work1/web-krkr/diag_visual_capture.js
node /Users/xiabin/my_work1/web-krkr/diag_title_click.js
node /Users/xiabin/my_work1/web-krkr/diag_progress_first_line.js
node /Users/xiabin/my_work1/web-krkr/diag_perf_story_step.js
```

WebGL 专项需要新增或扩展 `diag_webgl_renderer.js`，用于同一场景 CPU-IR / WebGL 双截图、texture registry、texture-missing、unsupported-command 和 fallback reason。

media 回归：

```bash
node /Users/xiabin/my_work1/web-krkr/diag_audio_state.js
node /Users/xiabin/my_work1/web-krkr/diag_video_wait.js
```

`diag_audio_state.js` 当前用于 phase3B 回归；后续可扩展或新增主流程 audio survey，确认原游戏脚本自然触发的 BGM/SE/voice 也走同一 FFmpeg/WaveSoundBuffer 链。

`diag_video_wait.js` 当前用于 phase4 movie A/V 回归。长 OP 可用：

```bash
DIAG_VIDEO_STORAGE='http://127.0.0.1:8085/DRACU-RIOT!/video.xp3>OP_low.wmv' \
DIAG_VIDEO_EXPECT_WIDTH=640 \
DIAG_VIDEO_EXPECT_HEIGHT=360 \
DIAG_VIDEO_EXPECT_NATURAL_COMPLETE=0 \
DIAG_VIDEO_ARTIFACT=/tmp/krkr-oplow-video-audio-summary.json \
DIAG_VIDEO_SCREENSHOT=/tmp/krkr-oplow-video-audio-frame.png \
node /Users/xiabin/my_work1/web-krkr/diag_video_wait.js
```

常规低层：

```bash
node /Users/xiabin/my_work1/web-krkr/diag_visual_capture.js
node /Users/xiabin/my_work1/web-krkr/diag_title_click.js
node /Users/xiabin/my_work1/web-krkr/diag_click_offset.js
node /Users/xiabin/my_work1/web-krkr/diag_psb_dump.js --no-click
node /Users/xiabin/my_work1/web-krkr/diag_progress_first_line.js
```

正文/菜单相关：

```bash
node /Users/xiabin/my_work1/web-krkr/diag_system_click.js
node /Users/xiabin/my_work1/web-krkr/diag_system_menu.js --scenario=save,load,system
```

统一入口：

```bash
node /Users/xiabin/my_work1/web-krkr/diag_suite.js gate
node /Users/xiabin/my_work1/web-krkr/diag_suite.js survey --fail-fast
```

显式浏览器验收：

```bash
HEADLESS=false node /Users/xiabin/my_work1/web-krkr/diag_psb_dump.js --headed --detach-browser
```

## 浏览器关键约束

- canvas backing 固定 `1280x720`；
- CSS 负责 16:9 等比缩放；
- 点击诊断必须同时记录 page 坐标和 SDL/KRKR 坐标；
- 默认浏览器路径不把连续 `mousemove` / hover 转发给 KRKR 脚本；菜单和按钮验收应以 click/tap/down/up 为准，桌面 hover 效果不是 wasm 主目标；
- COOP/COEP 保持开启，SharedArrayBuffer 可用；
- Range / no-store cache 不能去掉，XP3 大文件读取依赖它；
- `gameRoot` 是只读游戏文件夹，`System.dataPath` 是可写 IDBFS overlay；随包 `savedata/` 只能 non-overwrite seed，缺失的系统变量文件必须由游戏 TJS / `Dictionary.saveStruct` 创建，不能由 JS 手写二进制格式；
- 脚本等待应使用 title-ready / engine state / 可观测事件链路，而不是固定 sleep 或像素统计；
- media 探针必须用真实文件样本，不能只按扩展名判断 codec 能力；
- 浏览器原生 codec 能力只作为对照，不作为是否接 FFmpeg 的决策条件；
- WebGL 验收必须保存截图和 texture/command 摘要；失败时不能只留下黑屏。

## 必读文档

- `/Users/xiabin/my_work1/web-krkr/PROJECT_CONTEXT_WEB.md` — 当前事实
- `/Users/xiabin/my_work1/krkrsdl2/PROJECT_CONTEXT_ENGINE.md` — 引擎事实
- `/Users/xiabin/my_work1/krkrsdl2/PORTING_STRATEGY_ENGINE.md` — 引擎路线
- `/Users/xiabin/my_work1/krkrsdl2/WEBGL_RENDERER_PLAN_2026-05-18.md` — WebGL renderer 计划
- `/Users/xiabin/my_work1/krkrsdl2/STUB_HACK_AUDIT.md` — stub/hack 风险
