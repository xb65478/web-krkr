# 立绘资源加载诊断 - 2026-05-13

目标：记录 DRACU-RIOT! 正文阶段角色立绘资源加载链的真实问题、修复点和验收证据。

## 结论

立绘资源加载失败的根因是 AutoPath 没把 `data.xp3>fgimage/直太/` 映射到同级外置包 `fgimage.xp3>直太/`。因此 `StandImage.tjs` 中短名查询 `直太a_info.txt` 找不到，`.stand` 脚本提前 return，后续立绘 TLG 图块不会加载。

已在引擎侧修复：`StorageIntf.cpp::TVPAddAutoPath()` 在 Emscripten 路径下为 archive subfolder 自动补 sibling archive mirror。用户手动推进到「いやー、楽しみだなー」时，角色立绘已经可见。

## 失败链

浏览器日志证明主流程已到达目标 sceneplay：

```text
[KENV] sceneplay cur=49 next=50 scene=★プロローグa（始まり）.ks*prologue_A objType=String value=cg_直太.STAND
[KENV] gettext id=5 type=Object text=「いやー、楽しみだなー」 name=直太 disp=
```

`.stand` 脚本也已被检查并加载：

```text
[STG-EXIST] path=event_直太.stand.tjs exists=0
[STG-EXIST] path=motion_直太.stand.tjs exists=0
[STG-EXIST] path=直太.stand exists=1
[SCRIPT-LOAD-ALL] shortname=直太.stand
```

真正失败点在 `StandImage.tjs` 读取 `.stand` 后继续检查 `直太a_info.txt`：

```javascript
var infofile = .filename + "_info.txt";
if (!Storages.isExistentStorage(infofile)) {
    dm(...);
    return;
}
```

旧失败日志：

```text
直太.stand:データ定義ファイルが存在してません base:直太a filename:直太a
```

包体内容实际存在：

```text
fgimage.xp3>直太.stand
fgimage.xp3>直太/直太a_info.txt
fgimage.xp3>直太/直太a_*.tlg
```

修复前运行时 AutoPath 只有：

```text
data.xp3>fgimage/直太/
fgimage.xp3>
```

缺少：

```text
fgimage.xp3>直太/
```

所以短名 `直太a_info.txt` 不能解析到 `fgimage.xp3>直太/直太a_info.txt`。

## 修复

引擎侧实现位置：

- `krkrsdl2/external/krkrz/base/StorageIntf.cpp`

新增逻辑：

当 `TVPAddAutoPath()` 收到 archive subfolder，比如：

```text
data.xp3>fgimage/直太/
```

并且同目录存在 sibling archive：

```text
fgimage.xp3
```

则自动补：

```text
fgimage.xp3>直太/
```

这是通用规则，不硬编码 DRACU 或角色名；同样适用于 `evimage/BIG`、`voice/nao` 等“data.xp3 内路径对应外置同名 xp3”的布局。

## 验收证据

启动阶段自动注册 mirror：

```text
[AUTO-PATH] sibling-archive source=http://127.0.0.1:8085/DRACU-RIOT!/data.xp3>fgimage/直太/ mirror=http://127.0.0.1:8085/DRACU-RIOT!/fgimage.xp3>直太/
```

AutoPath 查询中出现新路径：

```text
AutoPath checking: http://127.0.0.1:8085/DRACU-RIOT!/fgimage.xp3>直太/
```

目标处 `info.txt` 已能找到：

```text
[STG-EXIST] path=直太a_info.txt exists=1
```

随后开始加载立绘图块：

```text
[LOAD-IMG] LoadImages called: name=直太a_642
[LOAD-IMG] Result: 200x181 ...
[LOAD-IMG] LoadImages called: name=直太a_581
[LOAD-IMG] Result: 974x2583 ...
```

用户在浏览器实测反馈：角色立绘已经显示。

## 日志级别

当前追踪立绘加载推荐使用：

```text
http://127.0.0.1:8085/?loglevel=2
```

L2 保留本问题需要的 `[AUTO-PATH]`、`[STG-EXIST]`、`[KENV]`、`[LOAD-IMG]` 等证据；高频 range cache、字体读取、事件 tick、surface / bitmap completion、hit-test tree、`[TJS-CALL]` 保留在 L3。
