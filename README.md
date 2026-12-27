# 漫嵌（ManQian）— Photoshop 字体 / OCR / 漫画修补 面板

运行在 Photoshop 里的 CEP 面板扩展，面向漫画嵌字 / 汉化排版：

- **字体库**：`Fonts` 文件夹即字体库，子文件夹 = 字体组；支持标签、收藏、拖拽排序、搜索、预览、字体检测。
- **OCR 识字**：框选文字 → 本地 PP-OCRv6 识别 → 编辑 → 按原位置生成可编辑文字图层；支持字体识别报告。
- **LaMa 修补**：框选文字或图案 → 本地 Big-LaMa 推理 → 贴回「修补选区」图层，支持多版本对比、采用、重新修补。
- **备份**：设置页可把设置 + 字体库导出为 zip，换机器导入恢复。

整个插件 **完全离线运行**，推理模型与 Python 运行时随完整包分发，运行时不联网。

## 安装

### 使用发布包（推荐）

发布分为两个压缩包：

- **资源包** `ManQian-base-<版本>.7z.001...`：Python 运行时、OCR / 字体识别 / 修补模型、Fonts 字体库（体积大、不常改）
- **程序包** `ManQian-app-<版本>.7z`：插件代码、界面、配置、清单、说明、签名文件（体积小、更新频繁）

安装 / 更新：

1. 把 `ManQian-base-<版本>.7z.001` 及其分卷放到同一文件夹，用 7-Zip / WinRAR / Bandizip 右键 `.7z.001` →「提取到当前文件夹」，得到 `漫嵌` 文件夹（只需解压 `.001`）。
2. 把 `ManQian-app-<版本>.7z` 解压到 `漫嵌` 所在目录，合并覆盖程序文件。
3. 把 `漫嵌` 文件夹放到 `%APPDATA%\Adobe\CEP\extensions\`（应为 `…\extensions\漫嵌\Extension\index.html`）。
4. 双击 `漫嵌\漫嵌签名.reg` 导入注册表（开启 CEP 调试模式，只需一次）。
5. 重启 Photoshop →「窗口 → 扩展（旧版）→ 漫嵌」。

以后更新只需下载新的 **程序包**，解压覆盖到 `漫嵌` 目录即可，不用重新下载资源包。

> 完整单包（`ManQian-1.0-full.7z.001~003`）仍可用：解压后直接得到 `漫嵌` 文件夹，再按上面第 3~5 步安装。

## 源码调试

源码仓库不含运行时、模型权重和字体库：

| 内容 | 位置 |
|---|---|
| Python 运行时 | `Extension/runtime/python/` |
| OCR / 字体识别模型 | `Extension/ocr/models/`、`Extension/ocr/yuzumarker-fontdetection/` |
| LaMa 修补模型 | `Extension/repair/lama-manga.safetensors` |
| 字体库 | `Fonts/`（与 `Extension` 同级） |

缺少权重时插件仍可打开，对应功能会提示模型缺失。

## 目录结构

```
漫嵌/
├─ Extension/          程序（界面、JS、JSX、OCR/修补服务、运行时、模型）
├─ Fonts/              字体库（子文件夹 = 字体组）
├─ CSXS/manifest.xml   顶层 CEP 清单
├─ 使用说明.txt
└─ 漫嵌签名.reg
```

开发资料（架构文档、交接记录、测试脚本）在 `.dev/`。

## 开发

- 面板逻辑：`Extension/js/`（ES5，兼容 CEP 11）
- 宿主脚本：`Extension/jsx/jsx_main.jsx`
- 本地服务：`Extension/ocr/ocr_server.py`、`Extension/repair/repair_server.py`
- 仅支持 Windows 10/11 x64，Photoshop 2022（23.0）及以上

```powershell
powershell -ExecutionPolicy Bypass -File .dev\dev\run-tests.ps1
# 发布打包：默认生成完整发布目录；加 -Split 生成 base（静态资源）+ app（程序代码）两个目录
powershell -ExecutionPolicy Bypass -File .dev\dev\package-release.ps1 -Split
```

## 第三方模型

- OCR：PP-OCRv6（PaddleOCR 系）
- 字体识别：YuzuMarker FontDetection
- 图像修补：Big-LaMa（anime-manga 微调版）
