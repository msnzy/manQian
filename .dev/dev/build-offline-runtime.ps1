# 重建自包含推理运行时 Extension\runtime\python 与内置离线模型 Extension\model\ocr\models
# 需要本机已安装 Python 3.11（含 requirements-runtime.lock 中的依赖）；不会联网下载。
param(
    [string]$PythonHome = "C:\Users\msnzy\AppData\Local\Programs\Python\Python311",
    [string]$ModelsCache = (Join-Path $env:APPDATA "mang\models")
)
$ErrorActionPreference = "Stop"
$devRoot = Split-Path -Parent $PSScriptRoot
$root = Split-Path -Parent $devRoot
$program = Join-Path $root "Extension"
$dst = Join-Path $program "runtime\python"
if (-not (Test-Path (Join-Path $PythonHome "python.exe"))) { throw "未找到 Python 3.11：$PythonHome" }
New-Item -ItemType Directory -Path $dst -Force | Out-Null

# 裁剪复制：排除与推理无关的大包 / 缓存 / 文档测试
$xd = @(
    "PySide6", "shiboken6", "playwright", "unidic_lite", "fugashi", "fugashi.libs",
    "onnxruntime", "uv", "pyautogui", "mouseinfo", "pyscreeze", "pygetwindow", "pyrect",
    "pymsgbox", "pyperclip", "pytweening", "win32", "win32com", "win32comext", "pythonwin",
    "adodbapi", "isapi", "pywin32_system32", "__pycache__", "ensurepip", "idlelib",
    "tkinter", "turtledemo", "tcl", "Doc", "Tools", "include", (Join-Path $PythonHome "Lib\test")
)
$rcArgs = @($PythonHome, $dst, "/E", "/MT:16", "/R:1", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/XD") + $xd
& robocopy @rcArgs | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy 复制运行时失败，exit=$LASTEXITCODE" }
$pth = Join-Path $dst "Lib\site-packages\pywin32.pth"
if (Test-Path -LiteralPath $pth) { Remove-Item -LiteralPath $pth -Force }

# 复制离线 PP-OCRv6 模型（已存在则跳过）
$modelDst = Join-Path $program "model\ocr\models"
New-Item -ItemType Directory -Path $modelDst -Force | Out-Null
foreach ($name in @("PP-OCRv6_medium_det_safetensors", "PP-OCRv6_medium_rec_safetensors")) {
    $target = Join-Path $modelDst $name
    if (-not (Test-Path (Join-Path $target "model.safetensors"))) {
        $src = Join-Path $ModelsCache $name
        if (-not (Test-Path (Join-Path $src "model.safetensors"))) { throw "缺少离线模型缓存：$src" }
        & robocopy @($src, $target, "/E", "/MT:16", "/R:1", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/XD", ".cache") | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "复制模型失败：$name" }
    }
}

# 验证隔离运行时
$env:PYTHONHOME = $dst
$env:PYTHONNOUSERSITE = "1"
$env:HF_HUB_OFFLINE = "1"
$env:TRANSFORMERS_OFFLINE = "1"
Remove-Item Env:PYTHONPATH -ErrorAction SilentlyContinue
& (Join-Path $dst "python.exe") -c "import numpy, cv2, PIL, torch, transformers, fastapi, uvicorn, safetensors; print('RUNTIME_OK', torch.__version__, transformers.__version__)"
if ($LASTEXITCODE -ne 0) { throw "运行时导入自检失败" }
$size = (Get-ChildItem -LiteralPath $dst -Recurse -File | Measure-Object Length -Sum).Sum
"已生成运行时：{0}（{1:N1} MB）" -f $dst, ($size / 1MB)
