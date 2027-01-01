# 漫嵌 架构说明

## 1. 总体结构

```
┌──────────────────────────── Photoshop 2023+（CEP 11+ 面板，内置 Chromium + Node）────────────────────────────┐
│  Extension/index.html + css/*（程序文件夹；安装到 extensions/漫嵌/Extension，顶层 CSXS 包装清单指向 Extension）   │
│    ├─ js/local-service.js   本地服务管理器：令牌、动态端口、运行时解析、健康检查、失败回退、ftProgramRoot 解析  │
│    ├─ js/main.js / ui.js    字体列表、标签、设置、页面路由、Fonts 定位（../Fonts）、拖入导入 / 移出字体库          │
│    ├─ js/font-folder.js     Fonts 扫描 + 导入/移出（.removed）+ 调用 tools/font_install.py 安装字体（内置运行时） │
│    ├─ js/repair.js          LaMa 修补界面（通过 FTLocalService.ensureService("repair") 拉起服务）             │
│    ├─ node_modules/pinyin   拼音首字母搜索（js/search-ui.js require("pinyin")，不再内置纯 JS 字表）             │
│    └─ jsx/jsx_main.jsx      ExtendScript：读取选区、复制到剪贴板、生成/更新文字图层、导出修补图、贴回图层       │
└───────────────┬──────────────────────────────┬───────────────────────────────┬─────────────────────────────┘
                │ Node http（127.0.0.1 + X-MF-Token）                                          │ 浏览器打开报告页
                ▼                              ▼                               ▼
       OCR / 字体识别服务             字体报告服务（按需）               LaMa 修补服务
       model/ocr/ocr_server.py              model/ocr/report_server.py             model/repair/repair_server.py
       FastAPI + uvicorn              http.server + report_core.py     FastAPI + uvicorn
       model/ocr/models/PP-OCRv6*           data_root()/font-reports/        model/repair/lama-manga.safetensors
       model/ocr/yuzumarker-fontdetection   （退出后自动释放端口/内存）         CPU torch 推理
       全部由 runtime/python 启动（PYTHONHOME=runtime/python，强制离线）
```

## 2. 本地服务管理与动态端口

- `js/local-service.js` 是面板侧唯一负责启动/复用/回收本地服务的地方，对外提供 `FTLocalService.ensureService(spec, cb)`：
  1. **运行时解析** `pythonCandidates(extensionRoot)`：`FONTAGS_PYTHON`（仅调试覆盖）→ `<ext>/runtime/python/python.exe` → 系统 `python`。内置运行时子进程环境包含 `PYTHONHOME`、`PYTHONNOUSERSITE=1`、`PYTHONUTF8=1`、`HF_HUB_OFFLINE=1`、`TRANSFORMERS_OFFLINE=1`，并删除 `PYTHONPATH`；同时设置 `FONTAGS_DATA_DIR=<configDir>` 统一 Python 侧数据目录。
  2. **令牌**：`getToken(configDir)` 读写 `<configDir>/.service-token`（首次随机生成 48 位十六进制），所有服务启动参数传 `--token`，所有面板 HTTP 请求（`ocrHttpPort`）附带 `X-MF-Token`。
  3. **端口**：不再使用固定端口。`pickFreePort()` 通过 Node `net` 在 `127.0.0.1:0` 申请空闲端口；成功后写入 `<configDir>/service-state.json` 的 `ocrPort / reportPort / repairPort`。
  4. **复用与重启**：先对 `service-state.json` 中的端口做带令牌健康检查，并校验 `health.service`（`manqian-ocr / manqian-repair / manqian-report`）与 `ready`；可用则直接复用；不可用则选新端口重新启动。旧版本遗留的固定端口服务不会干扰新流程。
  5. **快速失败与回退**：spawn 失败（ENOENT 等）或子进程提前退出立即判定失败并切换下一个候选运行时；就绪等待由 `ready(obj)` / `fatal(obj)` 驱动，总超时 15–30 秒；失败信息汇总各候选原因并指向日志文件。
  6. 并发调用按服务名合并（`inflight`），避免重复拉起同一服务。

服务退出策略：
- 报告服务在浏览器标签页关闭约 3 秒后退出（`os._exit(0)`），下次点击「详细信息」由管理器重新分配端口/拉起；
- OCR / 修补服务常驻，空闲 300s / 600s 释放模型内存（下次请求按需重载）。

## 3. 安全边界

- 所有 FastAPI 服务通过 `model/ocr/service_guard.py` 的 `add_auth_middleware` 校验 `X-MF-Token`（常量时间比较）并拒绝带有非本机同源 `Origin` 的请求；
- `model/ocr/report_server.py`（http.server）：面板请求带 `X-MF-Token`；浏览器首次打开 `/font-report/<rid>?token=...` 校验后种下 `mf_token` Cookie（`Path=/; SameSite=Strict; HttpOnly`），页面内 `/state`、`/closed`、`/input.jpg`、`/font-sample/*` 均需通过 Header / Query / Cookie 三选一校验，并校验同源 Origin；面板调用 `/select`、`/health` 时带 Header；
- 文件路径白名单（`service_guard.is_allowed_path`）：OCR 的 `image_path`、修补的 `image_path`/`mask_path` 只允许位于 `FONTAGS_DATA_DIR` 或系统临时目录内（`realpath` + `commonpath` 防目录穿越）；修补的 `output_path` 同样受限且必须以 `.png` 结尾；
- 字体助手 `tools/font_install.py` 只读写当前用户字体目录与 HKCU，不调用 PowerShell；清理模式只删除用户字体目录内、由缓存记录的文件。

## 4. OCR 与字体识别服务（model/ocr/ocr_server.py）

- 离线模型解析：`_resolve_model_dir(name)` 优先 `<ext>/model/ocr/models/<name>`，其次 `FONTAGS_OCR_MODELS` / 旧 `%APPDATA%/mang/models` 只读回退；`ensure_model(target)` 只做本地 `config.json + model.safetensors` 校验，缺失直接报错，不再联网下载。
- 接口：
  - `GET /health`：`service=manqian-ocr`、`ready/loading/error/font_ready/memory` 等；
  - `POST /ocr`：`{"clipboard":true,"max_side":1800}` 或 `{"image_path":...}`；`max_side` 解析失败回退 1800，范围夹紧 `[64, 4096]`；非对象请求体返回 400；模型首次加载失败时返回 503 + `ENGINE_ERROR` 具体原因；
  - `POST /font`：按 `imageId + box` 从 OCR 缓存原图裁剪，或 `image_path`；按需加载 YuzuMarker 模型；报告由 `report_core.save_report_to_disk()` 落盘到 `data_root()/font-reports/`，同时保留最近 30 条内存报告（30 分钟 TTL）。
- 报告路由仅由 `report_server.py` 提供；`ocr_server.py` 不再保留重复的 `/font-report/*`、`/font-sample/*` 路由。
- 推理线程与空闲释放：`ENGINE_LOCK` 串行化单次推理；`_release_idle_models` 在无活动请求且超过 `OCR_IDLE_UNLOAD_SEC` 时释放 OCR / Yuzu 模型并收缩工作集。

## 5. 字体报告服务（model/ocr/report_server.py + model/ocr/report_core.py）

- `report_core.py` 只依赖标准库（不含 numpy / cv2 / PIL / torch），负责报告读写、过期清理、HTML 渲染与样例图路径，被 OCR 服务与报告服务共同引用，避免报告服务启动时加载重依赖。
- 报告 HTML 对文本、字体名、路径均做 `html.escape`；`load_report_from_disk` / `save_report_to_disk` 对 rid 做 `^[A-Za-z0-9_-]{4,64}$` 校验，防止路径穿越；缺失报告页也会转义 rid。
- 单标签页切换：`/select?rid=...` 更新当前 rid；注入脚本轮询 `/state`，rid 变化时在同一标签页 `location.replace('/font-report/...')`。

## 6. LaMa 修补服务（model/repair/repair_server.py）

- 模型 `model/repair/lama-manga.safetensors` 与 `config.json` 同目录；自实现 Big-LaMa `FFCResNetGenerator`；`POST /repair` 接收原图与 mask 路径（可选 `origin: [x,y]` = 图像左上角在文档中的坐标），按 `ctx / max_side / dilate_px / feather_px`（均带范围夹紧）推理，只把 mask 区域写入结果 RGBA PNG；返回的 `paste_rect` / `window` 已按 origin 换算回文档坐标；默认输出到临时目录 `fonttags-repair`，若传 `output_path` 则必须位于允许目录且为 `.png`。
- 修补参数面板（page6）：上下文 `ctx`（0~1024）/ 膨胀 `dilate`（0~8）/ 羽化 `feather`（0~4）/ 推理最大边 `max_side`（128~4096）/ 推理设备 `device`（auto|cpu|gpu），持久化在 `g_settings.repairParams`（`repair.js repairParamsGet/SyncUI`，滑块 + 预设「快速/默认/精细/最佳」+ 恢复默认，滑块行/预设/设备均带精简新手提示 tooltip）；每次 /repair 请求带上这些参数，重新修补（regen）时 ctx/dilate/feather 仍用参数变体、`max_side` 与 `device` 用面板值。
- PyTorch 双构建：默认启用 CUDA 版 torch 2.14.1+cu130（`runtime/python/.../site-packages`），CPU 版 torch 2.15.0+cpu 保留在 `runtime/torch-cpu/`；`tools/switch_torch.py --status/--to cpu|--to cuda` 负责整组切换（torch/torchvision/dist-info 一起搬家）。GPU 加载后做一次 64×64 小图预热（首次 CUDA 前向要编译 kernel，约 9s→预热后每次约 1s）。
- 推理设备：`repair_server.py _device_info()` 按 `torch.cuda.is_available()` 选 cuda/cpu（GPU 不可用时自动回退 CPU）；`load_model(pref)` 把模型 `.to(device)`，`run_lama_on_window` 把输入搬到设备并 `.cpu()` 取回，显存不足时报错提示调小「最大边」或改 CPU；请求里的 `device` 与已加载设备不一致时在本次请求内重载模型；`/health` 与 `/repair` 响应带 `device / device_name / cuda_available / device_pref / torch_version / torch_cuda`，面板在「推理设备」同一行内按当前选择精简显示名称：选 GPU→显卡型号（如「RTX 5060」，无可用显卡显示「无显卡」），选 CPU→CPU 型号（`os.cpus()[0].model` 经 `repairShortCpuName` 精简，如「Ryzen 7 5700X」），选 自动→实际调用设备名（CUDA 可用显示显卡型号，否则显示 CPU 型号）；检测中显示「检测中…」，完整信息放在悬停 title（原详细状态句与下方独立状态行已移除）。
- 修补工作目录为 `<configDir>/repair`（`%APPDATA%/fonttags/repair`）；JSX `ps_repairPrepare` 把选区缓存到临时通道后，直接对当前文档 `saveAs` 副本导出整幅原图 PNG，再用临时蒙版图层（黑底 + 选区白色）导出 mask PNG 后立即删除该图层——全程不新建任何文档，`doc.suspendHistory` 把建通道/存选区/蒙版导出合并为一步历史；服务端按 mask bbox + ctx 自己裁窗口（`origin=[0,0]`），`ps_repairApply` 通过 `placeEvent` 贴回「修补图层」并清理临时通道。

## 7. 项目结构、字体库与字体安装

- 项目根目录（`漫嵌/`）外层可见：`Extension/`（程序，全部功能代码与资源）、`Fonts/`（外层字体库，与 Extension 平级）、`使用说明.txt`（给用户的安装/卸载/用法说明）；隐藏：`CSXS/manifest.xml`（顶层包装清单，指向 ./Extension/）、`.dev/`（开发脚本/测试/文档）。
- 不再提供一键安装 / 卸载脚本：把 `漫嵌` 文件夹复制到 `%APPDATA%\Adobe\CEP\extensions\`、开启 CEP PlayerDebugMode（HKCU\Software\Adobe\CSXS.11~19）即可加载；卸载即删除该文件夹与 `%APPDATA%\fonttags`（说明见 `使用说明.txt`）。
- CEP 只扫描 `extensions` 下一级扩展目录，不扫描 `extensions\漫嵌\Extension\CSXS`；因此安装脚本会在 `extensions\漫嵌\CSXS\manifest.xml` 生成顶层包装清单，把 `MainPath` / `ScriptPath` / `Icons` 改为 `./Extension/...`。程序运行时通过 `local-service.js` 的 `ftProgramRoot()` 识别 `<扩展目录>/Extension/index.html` 是否存在来得到程序根（预览 / 旧扁平结构回退为扩展目录本身）。
- `main.js: getFontsFolderPath()` 按顺序解析：`FONTAGS_FONTS_DIR`（调试/自定义覆盖）→ `<程序根>/../Fonts`（工作区 `漫嵌/Fonts`、安装后 `extensions\漫嵌\Fonts`）→ `<程序根>/Fonts`（兼容旧安装）；`font-folder.js` 的 `fontInstallToolInfo()` 优先用 `ftProgramRoot()`、包装扩展目录及相关候选（含 `parentDir/Extension`）定位 `tools/font_install.py` 与 `runtime/python`。
- **Fonts-only 原则与提醒设计**：定位字体、字体检测、当前文档字体、OCR 图层字体全部只从 `Fonts/` 扫描得到的 `fontages` 取字体，不会读取 Photoshop/系统字体列表来补全；系统已安装但不在 Fonts 的字体视为不可用。实现方式：
  1. 设置页新增「字体库」卡片：显示当前字体数量与路径，提供「安装字体」（隐藏 `<input type=file multiple accept=ttf/otf/ttc/otc>` → 复用 `ftImportDroppedFontFiles` 复制到 Fonts 并重扫/自动安装系统）与「打开文件夹」（`openFolderWithDefaultManager(getFontsFolderPath(), false)`）；文案明确“系统已安装但不在 Fonts 里的字体不会被识别”。
  2. 定位字体失败（`ui.js locateCurrentFont/locateMultipleCurrentFonts`）、当前文档字体筛选无匹配/部分缺失（`main.js prepareDocFontFilter/applyDocFontFilterPrepared`）均输出包含 Fonts 字体库 / 系统已安装也需放入 Fonts 的提示；字体检测页不显示 Fonts 库横幅提醒，多字体图层定位时优先定位已安装/已收录字体并只提示未安装的字体（`fontcheck-ui.js fcLocateLayerFonts`），OCR 生成文字组的路径标注在检测结果中隐藏（`fcDisplayPath`）。
  3. 设置页「OCR 图层字体」原「文字图层默认字体」改名并重做 UI：卡片（Aa 徽章 + 当前字体/说明 + 箭头）+ 内联面板（搜索框支持字体名/PostScript/拼音首字母、分组列表、自动优先当前选中字体、选中勾、空态引导「安装字体/放入 Fonts」、底部数量与「管理字体库」按钮）；字体名称节点加 `ocrgf_user` 类，i18n 跳过简繁转换，自动选项的界面文案照常转换。
  4. 原设置页「操作提示」区块与 `.ft_help_hint` 样式已删除。
- 顶层包装清单：CEP 只扫描 `extensions\<目录>\CSXS\manifest.xml`，因此 `漫嵌/CSXS/manifest.xml`（隐藏）已随目录提供，MainPath / ScriptPath / Icons 指向 `./Extension/...`。
- `Fonts/` 子文件夹即字体组，`Fonts.json` 与组内 `<组名>.json` 记录顺序与元数据；`FontFolder.scan()` 解析 TTF/OTF/TTC/OTC 并按 PostScript 名去重。以 `.` 开头的目录（如回收目录 `Fonts/.removed/`）不会被扫描、签名监听或布局同步处理。
- 字体拖入 / 删除：
  - 主界面监听文件拖拽（`dragenter/dragover/dragleave/drop`），用 `FileReader.readAsArrayBuffer` 读取拖入的 `ttf/otf/ttc/otc`，交给 `FontFolder.importFontFiles(folder, items)` 复制到 `Fonts/` 根目录；按字节比对跳过已存在的相同字体，同名不同内容自动加 ` (2)` 后缀；随后调用 `refurFontags` 重扫并自动安装缺失字体。
  - 选中字体后的底部「删除字体」按钮需二次确认；`FontFolder.removeFontFiles(folder, relPaths)` 把文件移动到 `Fonts/.removed/<时间戳>/<原相对路径>`，再从列表与 JSON 中移除并重扫。该操作只影响插件字体库，**不卸载 Windows 系统字体**（系统卸载仍由 `tools/font_install.py --cleanup` 负责；因为运行中的 Photoshop 可能持有字体文件，且系统字体可能被其他软件使用，默认不自动联动）。
- `FontFolder.ensureInstalled()` 计算字体集合签名并命中 `%APPDATA%/fonttags/font-install-cache.json` 缓存；未命中时写临时 payload JSON 并调用 `<程序目录>/runtime/python/python.exe <程序目录>/tools/font_install.py <payload>`：
  - Python 端通过 `winreg` 读取 HKCU/HKLM 字体注册表，复制缺失字体到 `%LOCALAPPDATA%/Microsoft/Windows/Fonts`，写入 HKCU 注册表，并用 `gdi32.AddFontResourceW` + `WM_FONTCHANGE` 刷新；
  - 返回 `{ok, added, addedPaths, already, failed, error}`；失败在面板底部提示（不再仅写 console）。
- 清理：`tools/font_install.py --cleanup <cache.json>` 删除缓存记录的 HKCU 注册表项和用户字体目录内对应文件。

## 8. 面板与前端约定

- 前端只用 ES5（`var` / `function`）+ jQuery 2.1.4，兼容 CEP 11 的旧 Chromium 88，也可在新版 CEP / Chromium 中运行；
- 程序文件夹 `Extension/` 内含全部运行代码与资源；项目根目录保留 `Fonts/`、`dev/`、`tests/`、文档与一键安装程序。
- 脚本模块划分（均加载于 main.js 之前，通过全局函数/变量协作，无构建步骤）：
  - `js/local-service.js`：本地服务令牌、动态端口、运行时解析、健康检查与 `ftProgramRoot()`；
  - `node_modules/pinyin`（2.11.2，含 object-assign / commander / keypress）：`js/search-ui.js` 在 CEP Node 环境直接 `require("pinyin")` 提供拼音首字母（含多音字组合），不再内置纯 JS 字表；`package.json` 记录依赖；
  - `js/font-folder.js`：字体扫描、安装、`importFontFiles` / `removeFontFiles`（`.removed` 回收）及离线语言识别；
- 脚本模块划分（均加载于 main.js 之前，通过全局函数/变量协作，无构建步骤）：
  - `js/fontcheck-ui.js`：字体检测页（打开时检测一次，之后点「重新检测」手动刷新，不再后台轮询）；
  - `js/ocr-ui.js`：OCR 页与 OCR 服务调用，含按需启动的图层存活轮询 `startOcrLayerPoll()` 与 OCR 按钮悬停预热；
  - `js/search-ui.js`：拼音/假名搜索、数量汇总、组徽章与匹配高亮；
  - `js/settings-ui.js`：设置页标题同步、输入清洗、IME 组合状态、标签栏显隐、OCR 图层字体选择器、帮助/更新日志弹层；
  - `js/drag.js`：拖拽模块（列表内拖拽排序、拖入/拖出字体组、拖到顶部标签栏打标签、原生拖动影像与自动滚动）；
  - `js/tags.js`：标签体系（标签大类/分类栏、标签筛选栏渲染、设置页标签管理增删改名排序与事件绑定）；
  - `js/main.js`：字体列表渲染/筛选、主题与设置持久化、页面路由与卸载清理（已从 9.4k 行拆到约 6.5k 行）；
  - `js/ui.js`、`js/repair.js`、`js/font-folder.js`、`js/PS_theme.js`、`js/i18n.js`、`js/hot-reload.js`。
- 静态检查与测试：`.dev/dev/lint.py`（ES6+ 语法扫描 / 全局函数重名 / index.html 引用文件 / Python 语法）由 `run-tests.ps1` 首先执行；`js_logic_test.html` 覆盖模块语法、local-service、font-folder、拼音、i18n 短语表；`test_core.py` 覆盖 P0/P3 回归断言；`smoke_services.py` 覆盖三个本地服务。
- 设置页：区块顺序为 字体库 → OCR 生成图层字体 → 功能标签 → 列表名称字体 → 主题 → 界面语言；字体库卡片 v2（图标徽章 + 数量胶囊 + 可点击路径行 `#font_lib_path_row` + 提示 + 双按钮）；OCR 生成图层字体下拉只显示字体名与字体组，不再显示 PostScript 名；原「帮助 / 更新日志」弹层已删除。
- i18n：`js/i18n.js` 先跑 `FT_TC_WORDS` 短语表（长词优先，覆盖字体/Photoshop/通用 UI 术语），再走 `FT_TC_FROM/TO` 字符表，最后 `FT_TC_CHAR_EXTRA` 兜底。
- 主要设置项：`fontNameUiFont`（列表名称用界面字体，body `font-name-ui`，预览模式不受影响）、主题 `theme`（`auto/light/dark`，设置页 `.ui_theme_hint` 独立于 `.ui_lang_hint`）、`ocrGenerateFont`（OCR 图层字体 postScriptName，空 = 自动优先选中字体）、字体库卡片与安装/打开动作等；
- 字体拖入导入支持主界面与设置页拖入：`ftCanDropFontFiles()` 允许 main/settings；设置页通过 `ftImportDroppedFontFiles(files, {keepPage:true})` 导入，`refurFontags(false, keepPage=true, ...)` 保持设置页并刷新字数与 OCR 字体选择器；`ftRefreshSettingFontsUI()` 统一刷新 `updateFontLibCardInfo()` 与 `fillOcrGenerateFontPicker()`。
- 空字体库引导：`showfontages()` 与 `refurDisplay()` 统一维护 `.lib-empty-tip`（Fonts 库字体总数为 0 时显示“Fonts 字体库为空”+「打开字体库设置」按钮；筛选为空与库为空不会叠加两条提示）；OCR 字体选择器中“已移除的字体（生成时回退为自动）”选项置顶显示在字体列表之前。
- 本地服务环境：`local-service.js buildEnv()` 固定注入 `PYTHONDONTWRITEBYTECODE=1`，插件启动的 OCR / repair / report / font_install 不再往程序目录写 `__pycache__`。
- 列表选中时的底部 `.editmod` 浮层：`js/ui.js` 的 `refWindowSize().fit()` 在列表高度收缩后保持贴底或把被裁切的选中行滚回可见区域，避免操作栏遮挡最后一行；组选中时 `.picknumber` 显示组数、`.pickunit_f` 显示组内字体数（<=320px 自动隐藏后半段）；
- 服务端口变量 `FT_OCR_PORT / FT_REPORT_PORT`（ocr-ui.js）与 `FT_REPAIR_PORT`（repair.js）初始为 0，由 `FTLocalService.ensureService` 回调写入；
- 字体报告的浏览器 URL：`http://127.0.0.1:<reportPort>/font-report/<rid>?token=<serviceToken>`；
- `js/hot-reload.js` 仅在扩展目录存在 `.hotreload-dev`（由 `dev/hot-update.js` 写入）时轮询 `.hotreload`，普通安装/发布包不产生磁盘轮询；
- `jsx/jsx_main.jsx` 的 `ps_ocrSaveTxtFile`：目标 TXT 存在且 payload 未带 `overwrite:true` 时返回 `reason:"exists"`，面板 `confirm` 确认后再覆盖；
- 自动语言标签：`js/font-folder.js` 读取 OS/2 `ulCodePageRange1`（GB2312 → 简体中文，Big5 → 繁体中文，JIS → 日文，韩文 → 韩文）优先于 name 表语言记录，因为内置华康字体同时带 0x404/0x804 名字记录；新扫描且无历史 JSON 的字体在 `buildNewFont()` 中自动带默认语言标签，已有字体保留用户维护的标签。

## 9. 测试与发布

- `tests/test_core.py`：纯 Python 单元测试（`unittest`），用内置运行时执行；包含项目结构（`Extension/` + 外层 `Fonts/`，无旧 `ManQian/`）、`node_modules/pinyin`、字体拖入/删除接线与安装脚本（`漫嵌\Extension`、`漫嵌\Fonts`、顶层包装清单、隐藏 CSXS）检查；并校验 `.dev/tests/` 三张测试素材存在、冒烟测试引用 `测试.webp/测试.jpg/测试.psd` 且不生成合成字体图片；
- `tests/js_logic_test.html`：无头 Chrome/Edge 加载，检查 `Extension/js/` 下所有面板 JS 语法，使用同步 XHR 迷你 CommonJS 加载器实测 `Extension/node_modules/pinyin` 的首字母/多音字结果，执行 `local-service.js` 令牌/运行时选择、简繁语言识别与关键改动防回归断言（含 `ftProgramRoot`、拖入/移出、顶层包装清单、设置页字体库/OCR 字体选择器、空库引导、服务环境不写 pycache）；
- `tests/smoke_services.py`：实际以动态端口启动 `Extension/model/ocr` 与 `Extension/model/repair` 三个服务，测试鉴权 401、非对象请求 400、路径白名单 400、OCR 识别、报告 Cookie、修补输出；测试素材统一直接取自 `.dev/tests/测试.jpg / 测试.webp / 测试.psd`（复制/裁剪到允许的临时数据目录；OCR 用 测试.webp，修补用 测试.jpg 中心裁剪，测试.psd 留给 Photoshop 手工验证）；`wait_ready` 对服务刚启动时的连接拒绝会重试；
- 防污染约定：`dev/run-tests.ps1`、`smoke_services.py` 的 ServiceProc、`js/local-service.js` 的 buildEnv 均设置 `PYTHONDONTWRITEBYTECODE=1`，避免运行测试或插件本地服务时在 `Extension/runtime` 里生成 `__pycache__`（曾产生约 75MB / 460 个目录，已清理）；
- `dev/run-tests.ps1`（`Extension/runtime/python` 运行时）串联以上测试，位于 `.dev/dev/`；`.dev/dev/package-release.ps1` 生成仅含 `Extension/` + `Fonts/` + `一键安装.cmd` 的干净发布目录（默认输出到 `漫嵌` 同级的 `漫嵌_Release`）；`.dev/dev/hot-update.js` 同步 Extension 与外层 Fonts 并生成隐藏顶层包装清单；`.dev/dev/build-offline-runtime.ps1` 重建运行时与模型；`Extension/tools/install.ps1` / 外层 `一键安装.cmd` 安装到 `%APPDATA%\Adobe\CEP\extensions\漫嵌\Extension` 与 `漫嵌\Fonts`（外层可见三项，CSXS 隐藏）。

## 10. 命名约定（兼容性说明）

历史遗留标识为兼容旧安装与用户配置**保持不改**：扩展 ID `com.nullice.pschan.fotags`、安装目录 `FonTags`、配置目录 `%APPDATA%/fonttags`、环境变量前缀 `FONTAGS_*`（以及旧别名 `MANG_*`）、部分老函数名（如 `refurFontags` / `seacher_start` / `fontages`）。新增代码与配置统一使用 `manqian-*` 服务标识（`manqian-ocr` / `manqian-repair` / `manqian-report`）、`js/local-service.js`、`tools/font_install.py` 与统一数据目录 `data_root()`（`FONTAGS_DATA_DIR`，默认 `%APPDATA%/fonttags`），不再新增 `mang` 路径或固定端口常量。

## 10. 本轮新增（P1 修复 + 体验增强）

- 原子写：`main.js ftWriteFileAtomic(path, text)`（写 `.tmp` 再 `renameSync` 覆盖，失败退回直接写）用于 `settings.json` 与 fontages；`font-folder.js writeTextIfChanged` 同样 `.tmp` + rename，避免 `Fonts.json` / 组名.json 写到一半损坏。
- 超长 payload 走文件：`main.js ftJsxJsonExpr / ftEvalJsxJson`——JSON 超过 `FT_JSX_PAYLOAD_LIMIT`（6000 字符）时写到 `<configDir>/jsx-payload.json`，只传 `{"__payloadFile": path}`；JSX 侧 `_ftMaybeFilePayload(data)` 统一在 `ps_ocrGenerateTextLayers / ps_ocrSaveTxtFile / ps_ocrLocateBox / ps_ocrCheckLayers / _ftRepairParsePayload` 里识别并读文件。
- OCR 竖排判定（两段式）：第一轮每个框只试一个朝向（普通框 none；高框 `h>w*1.25` 试 ccw——实测中文竖排 ccw 置信度 0.95~1.0）；置信度 ≥ 0.90 直接采信，否则第二轮补试 none / cw。若 `YUZU_ENGINE` 已加载（用户用过「识别字体」），`YuzuFontEngine.direction(crop)` 用方向头（输出第 6151/6150 维）判横/竖排来选朝向（`FONTAGS_OCR_VERT_HINT=0/1` 可关/强制；没加载时不专门加载它——实测单框 ~0.2s 比多跑两次 rec 还慢）。
- 原稿样式还原：`ocr_server.py analyze_ink_style(crop)` 统计 `fill`（前景墨色，离背景最远前 35% 的中位色）、`stroke`（外扩 2px 环带中位色，与背景/填充色都差 ≥ 55 且覆盖 ≥ 50% → 有描边，逐圈估宽度）、`italic/skew`（shear 扫描列投影最集中角，≥6° 且提升 6% 才判斜体）、`bold`；`_poly_rotation_deg(poly, vertical)` 由检测四边形估整行旋转角（`_pack_merged` 里给出，合并段取中位）。`/ocr` 每行带 `style`；面板 `ocrCleanStyle` 清洗、`ocrStyleBadgesHtml` 显示徽标、`ocrGenerateLayers` 把 `style` 带进 payload；JSX `_ftOcrApplyLineStyle / _ftOcrSetTextStroke / _ftOcrApplyLineRotation` 设文字颜色、fauxItalic / fauxBold、frameFX 外部描边（宽度按生成字号 / 原稿字号换算）、整行旋转（|角| < 2.5° 不转）。
- 已移除：OCR 识别历史（`History` 文件夹 / OCR 页「历史」按钮与面板 / `ocrHist*` 代码）与批量修补（JSX `ps_repairQueueAdd/ps_repairQueueClear/queueChannel`、面板队列逻辑 `repairBatchRun` 等与 `#repair_batch_bar` 界面），按用户要求删除。
- 字体列表虚拟滚动：`panel.css` 对「名称」模式的 `.fontitem` 加 `content-visibility: auto; contain-intrinsic-size: 240px var(--ft-row-h, 32px)`；`fontagasToHTML` 渲染后实测一行高度写入 `--ft-row-h`；预览模式行高不固定，不跳过（`body:not(.ft-view-preview)`）。
- 面板尺寸记忆：`g_settings.panelSize = {w,h}`，初始化 `ftApplyPanelSize()` 调 `__adobe_cep__.resizeContent(w,h)`，`ftBindPanelSizeMemo()` 在 resize 后防抖 500ms 记录。
- 备份（全量）：设置页末尾「备份」卡片 `#settings_io_card`：导出备份 / 导入备份 / 恢复默认。导出 / 导入通过内置运行时执行 `tools/backup.py`（标准库 zipfile）：zip 内含 `manifest.json`、`settings.json`、`fontages.json`、`Fonts/...`（字体文件 + Fonts.json / 组名.json，跳过 .removed）；导入时逐个安全解包（拒绝 .. / 绝对路径）并原子写入，完成后 `location.reload()`。恢复默认只删 settings.json（不动 Fonts）。`--history` 参数保留仅为兼容旧备份（OCR 识别历史功能已删除）。
- 设置页其他调整：字体库卡片去掉简介行（`fontlib_tip`）；「列表名称字体」按钮顺序改为 界面字体 → 字体本身，默认「界面字体」（`g_settings.fontNameUiFont = true`，老设置用 `fontNameUiDefaultV2` 标记忽略旧默认一次）；分段按钮 hover 显式 `box-shadow: none`（压掉深色皮肤 `.rito-button:hover` 的 inset 顶边高光）。
- 界面交互调整：修补页左下角「准备就绪」指示灯为绿色（`.repair_status_dot` 默认取 `--rp-green`）；搜索结果列表字体项同样可拖拽（`bindListDrag` 选择器同时包含 `.fontlist_search .fontitem`，落点用当前可见列表 `listDragBox()`，搜索态下拖动排序后重跑 `seacher_start` 重绘搜索结果）；搜索结果行右侧不再显示橙色所属字体组徽章（`.ft_lgroup` 已删）。

- 字体详细信息浮层交互（`main.js act_info` + `panel.css .info_box`）：
  - 行固定顺序：字族 → PostScript → 功能 → 字体组（仅字体行，字体组头不显示）→ 收藏；字体行可复制字段仍带行尾复制图标。
  - 「收藏」改为可点击按钮 `info_fav_btn`：点击复用列表星标 `.act_fav` 的切换逻辑（字体 / 字体组整组同步、nowSave、getbooList），随后刷新按钮星标与文案。
  - 「功能」改为下拉 `info_func_pick`：选项 = 功能大类（id=la）的 `tags`（按 `order` 排序）+「无」；选择后将该字体（字体组头则为整组）的 `tags_lang` 设为 `[tag]` 或 `[]`，再 `nowSave()` + `getbooList()`。
  - 「字体组」下拉 `info_group_pick`：按功能过滤——字体功能为「无」时列出全部字体组；否则只列同功能的字体组（组的功能 = `ftGroupFuncTag` 取组内字体 `tags_lang` 中出现最多的标签）；当前所在组总是保留并标✔，顶部提供「移出字体组」；选择后 `ftMoveFontIntoGroup / ftMoveFontOutOfGroup`（整组移空时移除空组）再 `ftAfterGroupChange`（`mergeSameNameGroups` + `_rebuildIndex` + `syncFontsFolderStructure(emptied)` + 重绘列表 / getbooList / 更新计数 / nowSave）。
  - 下拉菜单 `info_menu ft_info_menu` 挂在 `body` 上（`position: fixed`，按下拉按钮的 `getBoundingClientRect()` 定位，空间不够时向上翻）：字体行本身 `overflow: hidden` 会把菜单裁掉；点外部 / 关闭信息框时自动收起（`mousedown.ftinfomenu`）。
  - 点信息框内部（`closest(".info_box")`）不再触发字体项选中（`mousedown.ftlistpick` 提前 return）。
- 字体识别报告样例图（`report_core.py`）：`demo_sample_dirs()` 依次查 `Extension/model/ocr/yuzumarker-fontdetection/demo_fonts`（插件自带，已随包放入 6150 张 YuzuMarker 样例图）、`font-detection/demo_fonts`、`<model_root>/yuzumarker-fontdetection/demo_fonts`、`<model_root>/yuzumarker-font-detection-onnx/demo_fonts`（旧 ONNX 缓存）；之前只查前三处导致报告全部显示「暂无样例图」。候选字体属于 YuzuMarker 数据集（字体文件不随包分发），样例图只能使用数据集自带的固定文字「你好，世界 / 字型辨識 / Hello, world」。
- 拖动交互：`markTagDropChip` 不再等 320ms 悬停，拖到标签栏标签上立即 `enterTagForDrag` 进入该标签（松手在标签上仍直接落地）。
- 字体组复制图标发虚：去掉 `.opbar` 与 `.act_buttom` 的 opacity 过渡（`#test ... groupItem .opbar` 与 `#test .fontitem:not(.groupItem) .opbar` 的 `transition: opacity .22s …` 已删）——过渡会把 FontAwesome 图标提升为合成层，来回切组后文字反锯齿变灰发虚。
- 字体文件夹即时刷新：`main.js` 在原有 1.2s 轮询基础上新增 `fs.watch` 监听（根目录 + 一级子目录，`ftRearmFontsFolderFsWatch / ftScheduleFontsFolderRescan`，260ms 防抖，签名确实变了才扫）；`refurFontags` 扫描后先 `applyScanUI()` 立即更新界面，`FontFolder.ensureInstalled` 改为后台执行（只负责提示与「系统已安装」名单，不再阻塞列表刷新）。
- 修补状态灯：`--rp-orange`（浅 `#e0841a` / 深 `#f0a63a`），`.repair_status.busy .repair_status_dot` 用橙色 + 脉冲（修补中 / 应用中 / 正在采用 / 撤销 / 重做）；就绪与成功仍为绿色。
- 全部采用（`ps_repairAdoptAll`）：只保留每个修补选区的当前版本（多版本文件夹保留当前可见那一版，否则最后一版），不再新建文件夹 / 不再把单图层移进文件夹，也不再因多版本提前报错；面板 `repairAdoptAll` 去掉多版本拦截（`repairMultiVersionFolders / repairPromptMultiVersion` 已删）。
- 设置页「OCR 生成图层字体」下拉：`.ocrgf .ocrgf_panel` 改为 `position: absolute; left: 0; right: 0; top: 100%; z-index: 50`（挂在 `.ocrgf` 上），展开时直接盖住下方设置项，不撑高页面 / 不出滚动条。
- 设置页与底部操作栏微调：`.lll .fontlib_card` 改为无背景 / 无边框 / 无阴影的淡化样式（深色主题不再突出淡色块）；`#font_lib_path_row / #font_lib_path` 悬浮提示改为「把字体文件拖进 Fonts 文件夹即可安装（点击打开文件夹）」（不再显示完整路径）；`.fontlib_open` 显式 `box-shadow: none`（去掉皮肤 `.rito-button` 的 inset 顶边高光，避免看起来没贴紧边框）；「OCR 生成图层字体」简介→「仅列出 Fonts 字体库里的字体。」、子标题→「优先使用列表当前选中的字体」、「列表名称字体」简介→「只影响「名称」视图。」；`refPickfont` 选字体组时只显示「已选 N 组」（去掉「· M 个字体」），底部操作栏不再出界。
- 拖动与发光柔化：拖动落位（`drag.js doListDropOnItem`）不再 `fontagasToHTML` 整表重绘，改用 `applyFontsFolderDelta(null, fontages)` 增量同步 DOM（只移动/增删变化节点，拖完不整屏刷新）；拖到功能栏/收藏栏标签上：`markTagDropChip` 立即进入该标签，松手在标签或任意位置（`dragend` 兜底 `ftFinishUnexpectedDragEnd` + `ftDragPointInsidePanel`，记录最近 dragover 坐标）都会把拖动的字体/字体组默认放入该标签并保持该标签视图；提示文案改「松手即可放入「x」」。字体列表去掉 niceScroll（悬浮滑条在展开/收起、定位滚动时反复显隐就是“闪烁的滚动条”），改用原生细滚动条（`.fontlist::-webkit-scrollbar-thumb` 常驻不闪烁）；`.groupItem` 不再用 `content-visibility: auto`（只对 `.fontitem:not(.groupItem)`），消除展开/收起组时组头图标发虚闪烁；定位字体不再先 `collapseAllGroups()`，滚动改用 `ftScrollRowIntoView`（`scrollIntoView({behavior:'smooth'})`）；「只看当前文档字体」开关用 `ftSoftListRefresh` + `.ft-soft-dim` 做 110ms 淡出再切换。
- 标签栏统一：功能栏与收藏栏同一样式（透明底、同边框），标签胶囊高度 26→24px（22/26 的中间值），`.bottom_bar`/收起高度同步 24px。
- 设置页字体库：删除「漫嵌/Fonts」路径行（`#font_lib_path_row / #font_lib_path`、`ftFontLibraryDirLabel`、点击打开文件夹逻辑），悬停图标/标题 `Fonts 字体库` 提示「可以将字体拖入插件界面安装」。
- 本轮界面与功能修复：
  - 备份设置文案清理：删掉 h2 / 按钮 title 里的「OCR 识别历史」（功能已不存在）。
  - 设置页字体库：左按钮改为「打开文件夹」（`#font_lib_open_btn`，打开 Fonts 文件夹，悬停提示拖入即自动安装），右按钮改为「卸载字体」（`#font_lib_uninstall_btn`，红色，`ftUninstallMissingFonts` 调 `tools/font_install.py --prune <cache> <fontsDir>` 卸载已不在 Fonts 文件夹里的插件安装字体，并回写缓存 addedPaths）；删掉文件选择导入（`#font_lib_install_btn / #font_lib_install_input`），面板改成拖入即导入。
  - OCR 生成图层字体面板：去掉「管理字体库」按钮，数量（`ocrgf_count`）右对齐（`.ocrgf_foot { justify-content:flex-end }`）；「自动」改为「优先上次字体」：新增/持久化 `g_settings.ocrGenerateFontLast`，`ocrPickGenerateFont` 解析顺序 = 指定字体 → 上次使用 → 选中的字体 → 中文字体 → 任意字体，解析后回写 last。
  - 图标：字体库卡片 `fontlib_ico` 改 FontAwesome `fa-folder-open`；OCR 卡片/选项 `fa-font`；OCR 菜单「自动」选项 `fa-history`。
  - 拼音搜索修复：CEP 面板里 `require("pinyin")` 报 Cannot find module（解析不搜 node_modules）——`search-ui.js ftLoadPinyinModule()` 改用页面所在目录的绝对路径 `require(<extension>/node_modules/pinyin)`（再依次试 ocrExtensionRoot / ftProgramBaseDir / 裸名），`strToPinyinStr` 懒加载；主搜索与 OCR 字体搜索（均走 `strToPinyinStr`）恢复拼音首字母。
  - 搜索结果列表拖到标签：`enterTagForDrag` 在搜索视图下不再 `getbooList()`（重绘会销毁拖动源、打断原生拖动）；松手后 `commitTagDrop` 写入标签并重绘搜索结果；dragend 兜底逻辑不变。
  - 删除字体移入字体详细信息：去掉底部操作栏 `.act_font_remove` 与相关确认逻辑；浮层里原「收藏」行改为红色「删除」按钮（`info_del_btn`，fa-trash-o 红色，首次点击变「确认删除」，3s 超时复位，第二次调用 `removePickedFontsFromLibrary([ids])`，字体组头 = 整组）。收藏仍可用行尾星标。
  - 拖到功能栏标签的补充：`soloBarTag(kind, tag)` 在 kind 不是收藏栏（fv）时，把 `#bar_fav` 的勾选框全部勾上（收藏栏默认回到「全部」），避免之前只勾了「已收藏」导致刚放入新功能标签的字体被筛掉，看起来像没放进去。
  - 组重命名不遮挡：`startGroupRename` 不再隐藏组名 span，输入框插入到 `label` 之后（组头下方独立一行，`.fontlist .group > label + .gn_rename`），回车/失焦提交、Esc 取消。
- 本轮无闪烁优化：「只看当前文档字体」不再先切 body 的 `doc-font-filter`（会把折叠组里的全部字体展示出来，110ms 后才筛选→闪一帧全部字体）：改为 `ftRefreshDocFontFilterUI()` 在同一帧内 `getbooList()` + `updateDocFontButton()`（同时去掉 `ftSoftListRefresh` 淡出延时）；设置页「打开文件夹」按钮（`.fontlib_install`）改为淡蓝底（`rgba(59,157,234,0.12)` + 蓝字蓝边，无渐变）；OCR 字体下拉打开时不再 `setTimeout` + `scrollIntoView`（会先闪一帧顶部并把整页一起滚），改为同步根据 `getBoundingClientRect()` 计算并设 `menu.scrollTop`。
- 修补「全部采用」合并智能对象：`ps_repairPrepare` 记住修补时的活动图层为「被修补的图层」（`$.global.__ftRepairLastTarget = {docId, layerId, layerName}`）；`ps_repairAdoptAll` 保留每个选区当前版本后调 `_ftRepairMergeGroupToSmartObject(doc, g)`：按 id 找被修补图层 → 移进「修补图层」组底部 → `_ftRepairSortRootChildren`（修补选区N 升序在上、非修补选区图层在底部）→ 用临时组按原顺序装好子项后 `executeAction(stringIDToTypeID("newPlacedLayer"))` 转成智能对象（组里只剩它，名字取被修补图层名，如「图层 0」，内部为同名子组下的 修补选区在上/原图层在下）。后续修补仍按常规在组内新增 修补选区N（排序自动把它放在智能对象上方），再次「全部采用」会再次合并；面板清空撤销/重做栈并提示「已全部采用（N）并合并为智能对象「X」」。
- 定位 / 底栏柔和优化：定位字体展开原本折叠的字体组时 `ftSoftExpandGroup($group)` 给 `.group` 加 `.ft-group-soft-open`（组内行 0.24s 淡入上滑动画 `ftGroupSoftIn`，300ms 后移除）；名称 / 预览切换时底栏闪烁抖动的原因是预览输入框 `display:none/block` 导致底栏高度变化→列表重算：现在 `.preview_text` 始终 `display:block` 占位，仅用 `visibility/pointer-events` 切换（`ftSetPreviewTextInputVisible(show)`），底栏固定为“出现输入框”的高度。
- 修补「全部采用」合并智能对象（无临时文档的扁平版）：
  - 开始修补（`_ftRepairPrepareImpl`）就先检查并解锁被修补图层（含背景图层 `isBackgroundLayer = false` 与上锁标志）及修补图层组（`_ftRepairUnlockLayer / _ftRepairUnlockParents`）；`_ftRepairEnsureGroup` 取/建组时同样解锁，否则锁住时贴回图层放不进去；
  - 排行榜：`_ftRepairSortRootChildren` 改为编号大的（最新创建的）在上，非修补选区图层（底图 / 智能对象）在底部；
  - `_ftRepairMergeGroupToSmartObject`：收集修补选区（`_ftRepairCollectPatchesNewestTop`，递归展开版本文件夹，最新在上）并按顺序重命名为 修补选区1、2…；底图（被修补图层）在最下；`_ftRepairMergeLayersIntoFlatSO` 用 ActionManager `selectionModifier = addToSelection` 多选这些图层 → `newPlacedLayer`，智能对象内部直接是扁平图层（不再包文件夹 / 不嵌套），名字取底图名；`_ftRepairMoveToPlacement` 放回原被修补图层位置，`g.remove()` 删除修补图层文件夹；
  - 第二次及以后合并：目标已是智能对象时在本文件内 `rasterize(RasterizeType.ENTIRELAYER)` 把它变成普通图层当底图，再和新的修补选区一起重新合成一个扁平智能对象（全程不 `placedLayerEditContents`、不打开临时 psb 文档、不嵌套）；合并后更新 `__ftRepairLastTarget`；没有修补图层组时再次全部采用返回 `ok:true, reason:"no-group"`。
  - 第二次及以后合并（目标已是智能对象）：`_ftRepairInsertPatchesIntoSmartObject`：`placedLayerEditContents` 临时打开智能对象内容文档 → 把内容里的旧文件夹拍平 → 切回主文档倒序 `duplicate` 新补丁到内部 `PLACEATBEGINNING`（最上层）→ 内部所有修补选区按 top→bottom 重编号 修补选区1、2、…（原有补丁保留，不烘入底图）→ 保存关闭，删「修补图层」组；智能对象位置 / id 不变。
  - 修补页头部按钮图标：对比原图 / 全部采用改用内联 SVG（`#repair_compare_ico` / `#repair_adopt_all_ico`，14×14 `display:block` flex 居中，`#repair_compare_btn.on .repair_eye_slash` 显示斜线表示对比中）。
- 本轮修复/优化：
  - 字体文件夹自动刷新加固：`fs.watch` 监听 + 轮询 + 新增窗口 `focus` / `visibilitychange` 补检（`ftCheckFontsFolderOnFocus`），防止后台节流或漏事件时拖入 Fonts 文件夹后不刷新。
  - 字体组展开动画移除：去掉 `ftSoftExpandGroup` 与 `.ft-group-soft-open / ftGroupSoftIn`，定位字体时恢复之前直接展开的方式（保留平滑滚动）。
  - 底部提示条（`.fc_noticebar`）：按类型柔和背景色（成功淡绿 #eef7f1 / 警告淡琥珀 #fdf4e3 / 错误淡红 #fceeed，深色主题对应柔和暗色底）；修补页 `ftNoticeBottomOffset` 也避让 `.page6 .repair_status`；精简长提示与去掉低价值进度/提醒提示（如「系统已安装也需把字体文件放入 Fonts 文件夹」统一缩为「不在字体库中」等）。
  - 删除字体改为进回收站：`tools/font_install.py --recycle <files...>`（`recycle_files`，SHFileOperationW + FOF_ALLOWUNDO 等）；`removePickedFontsFromLibrary` 改调 `ftRunFontInstallTool(["--recycle"].concat(absPaths))`，不再移到 Fonts/.removed，成功后提示「已删除 N 个字体，可在回收站还原」。
- 卸载：关闭 Photoshop → 删除 `extensions\漫嵌` →（可选）删除 `%APPDATA%\fonttags` →（可选）`runtime\python\python.exe tools\font_install.py --cleanup %APPDATA%\fonttags\font-install-cache.json` 清理插件装进系统的字体（详见 `使用说明.txt`）。
- 恢复默认修复：`g_settingsResetPending` 开关——点「恢复默认」时置位并写空对象 `{}` 到 settings.json（loadSettings 读到空设置即全部回退默认），同时 `saveSettingsNow()` 在置位期间直接返回，避免面板重载前 beforeunload 里的保存把旧设置又写回去（以前会“点了没反应/要多点几次”）。字体库标题与路径行不再带悬浮说明；路径 tooltip 只显示完整路径。
