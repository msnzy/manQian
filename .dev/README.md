# 漫嵌（ManQian）—— Photoshop 字体 / OCR / 漫画修补本地面板

漫嵌是运行在 Photoshop 内的 CEP 面板扩展，面向漫画嵌字、汉化排版工作流：

- **字体管理**：支持外层 `Fonts/` 字体库（与程序文件夹平级）、标签 / 收藏 / 字体组、拖拽排序、搜索（`node_modules/pinyin` 拼音首字母 + 假名罗马音）、预览、字体检测与定位、自动安装到当前用户字体目录；
- **OCR 识字**：在 Photoshop 框选文字 → 本地 PP-OCRv6 识别 → 段落编辑 / TXT 编辑 → 在原位置生成可编辑文字图层；
- **字体识别**：右键 OCR 段落按需调用本地 YuzuMarker 模型给出中文候选字体，并在浏览器打开本地详情报告；
- **LaMa 漫画修补**：在 Photoshop 框选要去掉的文字或图案 → 本地 Big-LaMa 模型推理 → 结果贴回「修补图层」并支持多版本对比 / 采用 / 最终版。

整个插件 **完全离线运行**：推理模型与 Python 运行时均随插件分发，不需要用户另外安装 Python、Node 或任何第三方组件，运行时也不会联网下载模型。

## 运行要求

- Windows 10 / 11 x64
- Photoshop 2022（23.0）及以上（CEP 11 / Chromium 88 起；更新版本 CEP / Chromium 满足最低版本要求可直接加载）
- 无需安装 Python / Node / pip 包；程序文件夹 `Extension/` 自带 `runtime/python/`（约 827MB）、离线模型与 `node_modules/pinyin`

> CEP 面板内嵌的 Chromium 由 Photoshop 自带的 CEP 运行时决定，插件无法自行升级 Chromium；如需更新的 Chromium，请升级 Photoshop / CEP。

## 安装（手动复制，说明见根目录 `使用说明.txt`）

> 已移除「一键安装.cmd / 卸载.cmd / install.ps1 / uninstall.ps1」：现在把整个 `漫嵌` 文件夹复制到 `%APPDATA%\Adobe\CEP\extensions\`、开启 CEP PlayerDebugMode（HKCU\Software\Adobe\CSXS.11~19），重启 Photoshop 即可。根目录 `CSXS/manifest.xml`（隐藏）是现成的顶层包装清单，`使用说明.txt` 写给最终用户看（安装 / 卸载 / 用法，简短）。

## 离线运行时与模型

| 内容 | 位置（相对 `Extension/`） | 说明 |
|---|---|---|
| Python 运行时 | `runtime/python/` | Python 3.11.0 + 锁定依赖（见 `requirements-runtime.lock`），含 torch / transformers / fastapi / uvicorn / opencv / pillow 等 |
| PyTorch（双构建） | `runtime/python/.../site-packages/torch`（启用） + `runtime/torch-cpu/`（CPU 备份） | CUDA 版 torch 2.14.1+cu130 为默认（GPU 可用时自动用 CUDA，也可在修补参数里选 CPU）；CPU 版 torch 2.15.0+cpu 完整保留，用 `python tools/switch_torch.py --to cpu|cuda` 可整组切换（同一磁盘内改名，即时完成） |
| PP-OCRv6 文字检测/识别 | `model/ocr/models/PP-OCRv6_medium_det_safetensors`、`..._rec_safetensors` | 随插件内置，`ocr_server.py` 强制 `HF_HUB_OFFLINE=1` / `TRANSFORMERS_OFFLINE=1`，不再联网下载 |
| YuzuMarker 字体识别 | `model/ocr/yuzumarker-fontdetection/model.safetensors`（同目录 `demo_fonts/0..6149.jpg` = 6150 张候选字体样例图，共约 46MB，报告页按需读取） | 右键「识别字体」时按需加载 |
| LaMa 漫画修补 | `model/repair/lama-manga.safetensors` | 修补面板按需加载 |
| 拼音首字母 | `node_modules/pinyin`（2.11.2，含 object-assign / commander / keypress） | `js/search-ui.js` 通过 `require("pinyin")` 加载，不再使用内置纯 JS 字表 |
| 字体库（程序外层） | `../Fonts/`（即 `漫嵌/Fonts/`，安装后为 `extensions/漫嵌/Fonts/`） | 见下方字体许可提示 |

重建运行时：`.dev/dev/build-offline-runtime.ps1`；依赖版本记录在 `.dev/requirements-runtime.lock`；第三方许可见 `.dev/THIRD_PARTY_NOTICES.md`。

## 本地服务与安全

面板按需拉起三个只监听 `127.0.0.1` 的本地服务：OCR / 字体识别、字体报告（按需、浏览器关闭后自动退出）、LaMa 修补。

- **动态端口**：不再使用固定端口。每次分配空闲端口并写入 `%APPDATA%\fonttags\service-state.json`（`ocrPort` / `reportPort` / `repairPort`），面板重载后复用；端口被占用时自动换新端口。
- **访问令牌**：首次使用生成随机令牌保存在 `%APPDATA%\fonttags\.service-token`，所有接口必须携带 `X-MF-Token`；浏览器打开的字体报告页使用一次性 URL 令牌校验并种下 `SameSite=Strict; HttpOnly` Cookie。
- **Origin 校验**：拒绝跨站浏览器请求；面板 Node 请求不带 Origin。
- **路径白名单**：OCR / 修补服务只允许读取数据目录（`FONTAGS_DATA_DIR`，即 `%APPDATA%\fonttags`）与系统临时目录内的文件，`/repair` 的 `output_path` 仅允许写入上述目录且必须是 `.png`。
- **运行时回退**：`js/local-service.js` 按 `FONTAGS_PYTHON`（调试覆盖）→ 内置 `runtime/python` → 系统 `python` 依次尝试；spawn 失败或进程提前退出立即切换候选，不再空等固定超时。
- 日志：`%APPDATA%\fonttags\ocr-server.log`、`repair-server.log`、`report-server.log`。

## 目录结构

```
漫嵌/
├─ Extension/                   程序文件夹（复制到 extensions\漫嵌\ 后由 CEP 加载，全部功能代码与资源）
│  ├─ index.html  preview.html  mimetype  package.json
│  ├─ css/  font/  icon/        样式与静态资源
│  ├─ js/
│  │  ├─ local-service.js       本地服务管理器（令牌 / 动态端口 / 运行时回退 / 健康检查 / 程序根解析）
│  │  ├─ main.js                核心逻辑（字体列表、标签、拖拽导入/移出、主题、设置持久化、页面路由、Fonts 定位）
│  │  ├─ fontcheck-ui.js        字体检测页（扫描、统计、缺失检查、应用字体剪贴板、撤销重做）
│  │  ├─ ocr-ui.js              OCR 识字页（服务调用、识别结果、TXT、右键菜单、生成图层）
│  │  ├─ search-ui.js           搜索（node_modules/pinyin 拼音首字母 / 假名、结果汇总与高亮、组徽章）
│  │  ├─ settings-ui.js         设置页辅助、IME 输入处理、标签栏「更多」/显隐控制、OCR 图层字体选择器、帮助/更新日志弹层
│  │  ├─ drag.js                拖拽模块（列表内排序、拖入/拖出字体组、拖到标签栏打标）
│  │  ├─ tags.js                标签体系（标签大类/分类栏、筛选栏渲染、设置页标签管理）
│  │  └─ ui.js  font-folder.js  repair.js  PS_theme.js  i18n.js  hot-reload.js
│  ├─ node_modules/             pinyin@2.11.2 及其依赖（搜索使用）
│  ├─ jsx/jsx_main.jsx          Photoshop ExtendScript 桥接
│  ├─ model/ocr/                      OCR / 字体识别 / 报告服务与模型（ocr_server.py、report_core.py、report_server.py、service_guard.py、models/、yuzumarker-fontdetection/）
│  ├─ model/repair/                   LaMa 修补服务与模型（repair_server.py、lama-manga.safetensors）
│  ├─ tools/font_install.py     字体安装 / 清理助手（ctypes + winreg，替代 PowerShell）
│  ├─ runtime/python/           自包含 Python 运行时
│  └─ CSXS/manifest.xml         扩展自身清单（安装时据此生成顶层包装清单）
│  ├─ tools/font_install.py     字体安装 / 清理助手（ctypes + winreg，替代 PowerShell）
│  ├─ tools/backup.py           全量备份 / 恢复（设置 + Fonts 字体库）
│  ├─ tools/switch_torch.py     PyTorch 构建切换（CUDA / CPU）
│  ├─ runtime/python/           自包含 Python 运行时
│  └─ CSXS/manifest.xml         扩展自身清单（安装时据此生成顶层包装清单）
├─ Fonts/                       外层字体库（与 Extension 平级，不放进 Extension；安装后为 extensions\漫嵌\Fonts）
├─ 使用说明.txt                 给最终用户的简短说明（安装 / 卸载 / 使用方法）
└─ .dev/                        隐藏开发目录：dev/、tests/、文档、交接记录等，不随发布包分发
```

## 开发与测试

```powershell
# 安装：把整个「漫嵌」文件夹复制到 %APPDATA%\Adobe\CEP\extensions\，并开启 PlayerDebugMode（详见根目录 使用说明.txt）

# 一次性同步到扩展目录（默认不同步 827MB runtime；重建运行时后加 --with-runtime）
# 需要本机 Node（仅开发用；插件运行不需要 Node）
node .dev/dev/hot-update.js
node .dev/dev/hot-update.js --watch     # 会写入 .hotreload-dev 启用面板热重载

# 生成干净发布目录（默认输出到 漫嵌 同级 Desktop\漫嵌_Release，仅含 Extension / Fonts / 使用说明.txt（+ 隐藏 CSXS 顶层清单））
powershell -ExecutionPolicy Bypass -File .dev/dev/package-release.ps1

# 自动化测试
powershell -ExecutionPolicy Bypass -File .dev/dev/run-tests.ps1           # 静态检查(lint) + Python 单元测试 + 无头浏览器 JS 逻辑测试
python .dev/dev/lint.py                                                    # 只跑静态检查（ES6+ 语法 / 全局函数重名 / 引用文件）
powershell -ExecutionPolicy Bypass -File .dev/dev/run-tests.ps1 -Smoke    # 追加真实启动三个本地服务的冒烟测试

# 重建自包含运行时（需要本机 Python 3.11）
powershell -ExecutionPolicy Bypass -File .dev/dev/build-offline-runtime.ps1
```

测试覆盖重点：离线模型目录解析、OCR 接口输入校验、令牌鉴权与路径白名单、报告 HTML 转义与 rid 校验、字体安装助手参数、项目结构（`Extension/` 程序文件夹 + 外层 `Fonts/` + 顶层包装清单安装逻辑）、`node_modules/pinyin` 真实模块加载与拼音首字母、`local-service.js` 令牌/运行时选择、简繁语言识别、拖入导入/删除字体接线、关键界面改动断言、以及三服务冒烟（未授权 401、非对象请求 400、动态端口、OCR / 修补 / 报告鉴权与 Cookie）。

测试素材约定：以后测试统一直接使用 `.dev/tests/` 下的三张测试文件——`测试.jpg`、`测试.webp`、`测试.psd`，不再另外生成合成测试图。冒烟测试会把它们复制到临时允许目录后使用（OCR 用 `测试.webp`，修补用 `测试.jpg` 的中心裁剪区域，`测试.psd` 留给 Photoshop 手工/联动验证）。测试运行时统一设置 `PYTHONDONTWRITEBYTECODE=1`（测试脚本与插件启动本地服务时也会设置），避免在 `Extension/runtime` 里产生 `__pycache__` 污染扩展目录。

## 界面增强说明

- **字体库设定**：定位字体、字体检测、当前文档字体、OCR 图层字体等所有功能都只读取 `Fonts` 字体库；仅在 Windows 安装过但不在 `Fonts` 中的字体不会被识别。设置页新增「字体库」卡片：显示当前字体数量与路径，提供「安装字体」（选择字体文件复制到 Fonts 并自动安装到系统）与「打开文件夹」按钮，并用文案持续提醒该规则；定位失败、当前文档字体缺失、字体检测页「缺失/未收录」等场景也会明确提示把字体放入 Fonts。
- **OCR 图层字体**：原设置项「文字图层默认字体」改名「OCR 图层字体」，改用卡片式选择器 + 内联搜索面板（支持字体名/PostScript/拼音首字母过滤、分组展示、选中勾、空态引导与「管理字体库」入口）；只列出 Fonts 字体库中的字体。已选字体若已从字体库移除，会置顶提示“已移除的字体（生成时回退为自动）”。
- **空字体库引导**：Fonts 字体库为空时，主列表中央显示“Fonts 字体库为空”说明和「打开字体库设置」按钮（不会与筛选为空提示重复叠加），拖入字体或安装后可立即恢复列表。
- **字体拖入导入**：在主界面或设置页把 `.ttf / .otf / .ttc / .otc` 文件从资源管理器拖入插件窗口，显示“松开导入字体”提示后复制到外层 `Fonts/`（原文件不动，字节完全相同的字体自动跳过）；导入后自动重扫并安装缺失字体到当前用户字体目录。
- **删除字体（仅插件字体库）**：选中字体后底部出现「删除字体」，需点两次确认；字体文件会被移到 `Fonts/.removed/<时间戳>/...`（扫描忽略该目录，可手动恢复），并移除列表与 JSON 记录。**该操作不会卸载 Windows 系统中已安装的字体**；如需清理系统字体，仍使用 `tools/font_install.py --cleanup`。
- **列表名称字体**：设置页可在「字体本身 / 界面字体」间切换；选「界面字体」时字体名与组头使用清晰界面字体，空心/装饰字体更易读，「预览」模式仍用真实字体渲染预览文字。
- **搜索**：支持字体名、PostScript 名、基于 `node_modules/pinyin` 的拼音首字母（如 `hk` 搜「华康」、`fzjz` 搜「方正剪纸」）与日文假名罗马音；结果顶部显示找到数量，行内展示所属字体组徽章并高亮直接匹配片段。
- **工具栏**：顶部工具栏增加功能分组细分隔线（窄面板自动隐藏）与 aria-label；原设置页「操作提示」已按要求移除。
- **OCR / 修补**：OCR 空态按钮自动禁用；选中操作栏贴底时列表自动保持最后一行可见；窄面板（<305px）下字体推测信息换行到正文下方；鼠标在 OCR 入口停留 0.5 秒会静默预热服务。
- **自动语言标签**：新扫描 / 新导入的字体按 OS/2 代码页位与字体名自动识别「简体中文 / 繁体中文 / 日文 / 韩文 / 英文」作为默认功能标签（已有字体保留用户标签）。

## 字体许可提示

`Fonts/` 内的华康（DynaFont）、方正等字体多为商业字体，公开分发前必须确认再分发授权；若不具备授权，请替换为可再分发字体（如思源系列、霞鹜系列）或改为让用户自行导入已授权字体。

更多实现细节见 `ARCHITECTURE.md`，第三方组件与许可见 `THIRD_PARTY_NOTICES.md`，开发历史与问题记录见 `交接.txt`。
