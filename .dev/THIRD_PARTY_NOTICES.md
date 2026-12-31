# 第三方组件与许可提示

本插件随包分发以下第三方组件 / 模型，正式对外分发前请逐项核对上游许可原文并保留相应许可文本：

## 运行时与 Python 依赖（`runtime/python/`，版本见 `requirements-runtime.lock`）

| 组件 | 版本 | 许可（以官方仓库为准） |
|---|---|---|
| Python | 3.11.0 | PSF License |
| PyTorch | 2.15.0+cpu | BSD-3-Clause |
| Transformers | 5.23.0 | Apache-2.0 |
| tokenizers / safetensors / huggingface_hub | 见 lock | Apache-2.0 |
| FastAPI / Starlette / Uvicorn | 见 lock | MIT / BSD-3-Clause |
| NumPy | 2.4.6 | BSD-3-Clause |
| OpenCV (opencv-python-headless) | 5.1.0.95 | Apache-2.0（OpenCV 本体） |
| Pillow | 13.0.0 | MIT-CMU |
| 其间接依赖（pydantic、anyio、sympy、networkx 等） | 见 lock | 见各包 dist-info |

## 模型

| 模型 | 位置 | 来源 / 许可说明 |
|---|---|---|
| PP-OCRv6 medium det / rec | `model/ocr/models/PP-OCRv6_medium_*` | PaddlePaddle HuggingFace 仓库（PaddleOCR 系，Apache-2.0；请以模型仓库内 README / LICENSE 为准） |
| YuzuMarker FontDetection（ResNet50 safetensors 转换版） | `model/ocr/yuzumarker-fontdetection/` | mayocream/yuzumarker-fontdetection，声明 MIT；上游 JeffersonQin/YuzuMarker.FontDetection，训练字体集合为 VCB-Studio CJK 字体包（字体本身未随模型分发） |
| LaMa Manga Inpainting（Big-LaMa FFCResNetGenerator） | `model/repair/lama-manga.safetensors` | 详见 `model/repair/README.md`：声明 MIT；上游 LaMa（advimman/lama）与 Sanster 模型发布页，分发前请复核权重条款 |

## 字体（`Fonts/`）

`Fonts/` 内的華康（DynaFont）、方正等字体为商业字体，仅用于用户本机字体管理与排版预览，**不能默认视为可再分发**。公开分发插件前必须：
1. 核实每个字体文件的授权是否允许随插件分发；或
2. 将内置字体替换为开源可再分发字体（如思源宋体/黑体、霞鹜文楷等）；或
3. 不内置字体，改为首次启动让用户导入自己已获授权的字体。

## 前端库

- jQuery 2.1.4（MIT）、jQuery Templates（MIT）、jquery.nicescroll（MIT）、clipboard.js（MIT）、Font Awesome（SIL OFL 1.1 / MIT）、wanakana（MIT）、CSInterface.js（Adobe CEP 示例，MIT 风格许可）。
- `ManQian/node_modules/pinyin` 2.11.2（MIT，Hotoo/pinyin 及其词典数据）及依赖 `object-assign` 4.1.1（MIT）、`commander` 1.1.1（MIT）、`keypress` 0.1.0（MIT）；仅用于拼音首字母搜索，随程序文件夹分发并保留各自 LICENSE/README。
