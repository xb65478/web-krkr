# web-krkr

`web-krkr` 是 `krkrsdl2` WebAssembly 运行时的浏览器宿主项目。它负责加载 `krkrsdl2.js`、`krkrsdl2.wasm`，提供带 Range 请求支持的本地 HTTP 服务，并承载 DRACU-RIOT! 等吉里吉里 XP3 包体在浏览器里的启动、存档和诊断流程。

本仓库只保存宿主页面、WASM 产物、诊断脚本和移植状态文档，不保存商业游戏包体。

## 重要提示：不建议基于本项目继续构建

本仓库只是当前移植过程的宿主侧快照和资料留存，不建议看到本仓库的人以它为基础继续做新的 Web/KRKR 运行时开发。GitHub 上已经有进展更快、能力更完整的相关项目，建议优先参考或 fork 这些项目：

- [fenghengzhi/kirikiroid2-web](https://github.com/fenghengzhi/kirikiroid2-web)：相较于本项目，已经包含 WebGL 迁移、较多插件的深度逆向实现等更多能力；如果要继续开发，最建议优先 fork 这个项目。
- [AetherKiri/AetherKiri](https://github.com/AetherKiri/AetherKiri)
- [reAAAq/KrKr2-Next](https://github.com/reAAAq/KrKr2-Next)
- [2468785842/krkr2](https://github.com/2468785842/krkr2)
- [luxiaoling-mc/krkrsdl3](https://github.com/luxiaoling-mc/krkrsdl3)

## 仓库内容

- `index.html`：浏览器宿主页，负责初始化 Emscripten 模块、挂载存档目录并传入启动参数。
- `server.js`：本地开发服务器，默认监听 `http://127.0.0.1:8085/`，提供 COOP/COEP 头、`.wasm` MIME、XP3 Range 读取和目录列表能力。
- `krkrsdl2.js` / `krkrsdl2.wasm`：当前同步的 `krkrsdl2` WASM 构建产物。
- `diag_*.js`：围绕启动、标题点击、菜单、存档、音视频、motion 和视觉截图的诊断脚本。
- `PROJECT_CONTEXT_WEB.md` / `PORTING_STRATEGY_WEB.md`：当前浏览器宿主侧状态和推进说明。

## 运行 DRACU-RIOT! 包体

先准备本地 Node.js 环境。运行宿主页本身只需要 `server.js`，诊断脚本需要安装 `package.json` 中的依赖：

```bash
npm install
```

把 DRACU-RIOT! 的本地包体目录放在仓库根目录下，目录名使用默认值：

```text
web-krkr/
  DRACU-RIOT!/
    data.xp3
    fgimage.xp3
    bgimage.xp3
    bgm.xp3
    voice.xp3
    video.xp3
    ...
```

启动宿主服务器：

```bash
node server.js
```

然后在浏览器打开：

```text
http://127.0.0.1:8085/
```

默认情况下，`index.html` 会把启动目标解析为：

```text
/DRACU-RIOT!/data.xp3
```

也可以显式指定游戏目录和入口 XP3：

```text
http://127.0.0.1:8085/?game=/DRACU-RIOT!/&xp3=data.xp3
```

如果包体目录名称不同，把 `game` 参数改成对应目录即可：

```text
http://127.0.0.1:8085/?game=/你的包体目录/&xp3=data.xp3
```

## DRACU-RIOT! 运行约定

当启动目录匹配 `DRACU-RIOT!` 时，宿主页会默认追加 `-krkr-dracu-bringup`，用于当前移植线的 DR 样本启动流程。存档路径挂载在浏览器持久化文件系统 `/libsdl/krkrsdl2` 下，相关读写行为由 `diag_savedata_overlay.js`、`diag_storage_save.js`、`diag_config_write_readback.js` 等脚本覆盖。

## 常用诊断

```bash
node diag_suite.js gate
node diag_suite.js survey
node diag_title_click.js
node diag_progress_first_line.js
node diag_system_click.js
```

诊断脚本会按需启动 `server.js`，并把结果写入本地 `diag-results/`。该目录是运行产物，不应提交到仓库。

## 注意事项

- 本仓库不包含 DRACU-RIOT! 或任何商业游戏资源。
- 运行 WASM 需要通过 `server.js` 访问，不能直接双击打开 `index.html`。
- `server.js` 会设置跨源隔离所需响应头，保证 SharedArrayBuffer、WASM 线程和浏览器侧同步读取路径可用。
- 当前快照主要面向 DRACU-RIOT! 样本路径和移植诊断，不代表通用吉里吉里游戏已经完整兼容。
