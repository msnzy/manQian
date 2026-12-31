# 生成干净的发布目录
# 默认（完整包）：输出一个「漫嵌」文件夹（Extension + Fonts + 使用说明 + 签名 reg + 隐藏 CSXS 清单）
# -Split（拆分发布）：
#   <OutDir>\base\漫嵌  —— 不常改的大文件（Python 运行时、OCR/字体识别/修补模型、Fonts 字体库）
#   <OutDir>\app\漫嵌   —— 经常更新的程序代码（JS/JSX/Python 服务/配置/清单/说明/签名 reg）
#   两个目录各自压成 7z，发布时 base 放分卷、app 放单个小包；用户先解压 base 再解压 app 覆盖即可
param([string]$OutDir = "", [switch]$Split)
$ErrorActionPreference = "Stop"
$devRoot = Split-Path -Parent $PSScriptRoot
$root = Split-Path -Parent $devRoot
$programSrc = Join-Path $root "Extension"
if (-not $OutDir) { $OutDir = Join-Path (Split-Path -Parent $root) ("{0}_Release" -f (Split-Path -Leaf $root)) }
$OutDir = [System.IO.Path]::GetFullPath($OutDir)
if (Test-Path -LiteralPath $OutDir) { Remove-Item -LiteralPath $OutDir -Recurse -Force }
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
if (-not (Test-Path -LiteralPath $programSrc)) { throw "未找到程序文件夹：$programSrc" }

$fontsSrc = Join-Path $root "Fonts"
$docSrc = Join-Path $root "使用说明.txt"
$regSrc = Join-Path $root "漫嵌签名.reg"
$cxsSrc = Join-Path $root "CSXS"

function Copy-Fonts([string]$dstRoot) {
    if (-not (Test-Path -LiteralPath $fontsSrc)) { return }
    Write-Host "正在复制 Fonts 字体库 → $dstRoot\Fonts ..."
    & robocopy @($fontsSrc, (Join-Path $dstRoot "Fonts"), "/E", "/MT:16", "/R:1", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/XD", "__pycache__", ".removed") | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "复制 Fonts 失败（robocopy exit=$LASTEXITCODE）" }
}

function Copy-CommonFiles([string]$dstRoot) {
    if (Test-Path -LiteralPath $docSrc) { Copy-Item -LiteralPath $docSrc -Destination (Join-Path $dstRoot "使用说明.txt") -Force }
    if (Test-Path -LiteralPath $regSrc) { Copy-Item -LiteralPath $regSrc -Destination (Join-Path $dstRoot "漫嵌签名.reg") -Force }
    $cxsMan = Join-Path $cxsSrc "manifest.xml"
    if (Test-Path -LiteralPath $cxsMan) {
        $cxsDst = Join-Path $dstRoot "CSXS"
        New-Item -ItemType Directory -Path $cxsDst -Force | Out-Null
        Copy-Item -LiteralPath $cxsMan -Destination (Join-Path $cxsDst "manifest.xml") -Force
        try { attrib +h (Join-Path $cxsDst "manifest.xml"); attrib +h $cxsDst } catch { }
    }
}

if (-not $Split) {
    # ---------- 完整包（单个「漫嵌」目录） ----------
    Write-Host "正在复制程序文件夹 Extension → $OutDir\Extension ..."
    & robocopy @($programSrc, (Join-Path $OutDir "Extension"), "/E", "/MT:16", "/R:1", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NP",
        "/XD", "__pycache__", ".cache", ".git", ".hotreload-dev", "/XF", ".hotreload", ".hotreload-dev", "Thumbs.db") | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "复制程序文件夹失败（robocopy exit=$LASTEXITCODE）" }
    Copy-Fonts $OutDir
    Copy-CommonFiles $OutDir
    foreach ($junk in @(".hotreload", ".hotreload-dev")) {
        Get-ChildItem -LiteralPath $OutDir -Recurse -Force -Filter $junk -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
    }
    $size = (Get-ChildItem -LiteralPath $OutDir -Recurse -File | Measure-Object Length -Sum).Sum
    "已生成完整发布目录：{0}（{1:N1} MB）" -f $OutDir, ($size / 1MB)
    "结构：{0}\Extension + {0}\Fonts + {0}\使用说明.txt + {0}\漫嵌签名.reg + 隐藏 CSXS\manifest.xml" -f $OutDir
    "注意：Fonts/ 内商用字体分发前请确认授权（见 THIRD_PARTY_NOTICES.md）；正式分发请对扩展签名生成 ZXP。"
    exit 0
}

# ---------- 拆分发布：base（静态大资源） + app（频繁更新的程序） ----------
$baseRoot = Join-Path (Join-Path $OutDir "base") "漫嵌"
$appRoot = Join-Path (Join-Path $OutDir "app") "漫嵌"
$baseExt = Join-Path $baseRoot "Extension"
$appExt = Join-Path $appRoot "Extension"
New-Item -ItemType Directory -Path $baseExt -Force | Out-Null
New-Item -ItemType Directory -Path $appExt -Force | Out-Null

Write-Host "正在复制静态资源到 base\漫嵌 ..."
$baseDirs = @(
    @{ Src = (Join-Path $programSrc "runtime"); Dst = (Join-Path $baseExt "runtime") },
    @{ Src = (Join-Path $programSrc "model\ocr\models"); Dst = (Join-Path $baseExt "model\ocr\models") },
    @{ Src = (Join-Path $programSrc "model\ocr\yuzumarker-fontdetection"); Dst = (Join-Path $baseExt "model\ocr\yuzumarker-fontdetection") }
)
foreach ($bd in $baseDirs) {
    if (Test-Path -LiteralPath $bd.Src) {
        & robocopy @($bd.Src, $bd.Dst, "/E", "/MT:16", "/R:1", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/XD", "__pycache__", ".cache") | Out-Null
        if ($LASTEXITCODE -ge 8) { throw "复制 $($bd.Src) 失败（robocopy exit=$LASTEXITCODE）" }
    }
}
$lamaSrc = Join-Path $programSrc "model\repair\lama-manga.safetensors"
if (Test-Path -LiteralPath $lamaSrc) {
    $lamaDst = Join-Path $baseExt "model\repair"
    New-Item -ItemType Directory -Path $lamaDst -Force | Out-Null
    Copy-Item -LiteralPath $lamaSrc -Destination (Join-Path $lamaDst "lama-manga.safetensors") -Force
}
# 布局检测模型：权重放 base，配置文件留在 app 随代码更新
$tdSrc = Join-Path $programSrc "model\text-detection"
if (Test-Path -LiteralPath $tdSrc) {
    $tdDst = Join-Path $baseExt "model\text-detection"
    New-Item -ItemType Directory -Path $tdDst -Force | Out-Null
    Get-ChildItem -LiteralPath $tdSrc -File -Filter "*.safetensors" -ErrorAction SilentlyContinue | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $tdDst $_.Name) -Force
    }
}
Copy-Fonts $baseRoot

Write-Host "正在复制程序代码到 app\漫嵌 ..."
$excludeDirs = @(
    (Join-Path $programSrc "runtime"),
    (Join-Path $programSrc "model\ocr\models"),
    (Join-Path $programSrc "model\ocr\yuzumarker-fontdetection"),
    "__pycache__", ".cache", ".git", ".hotreload-dev"
)
$roboArgs = @($programSrc, $appExt, "/E", "/MT:16", "/R:1", "/W:1", "/NFL", "/NDL", "/NJH", "/NJS", "/NP", "/XD") + $excludeDirs + @("/XF", ".hotreload", ".hotreload-dev", "Thumbs.db", "*.safetensors")
& robocopy @roboArgs | Out-Null
if ($LASTEXITCODE -ge 8) { throw "复制 app 程序代码失败（robocopy exit=$LASTEXITCODE）" }
Copy-CommonFiles $appRoot
foreach ($junk in @(".hotreload", ".hotreload-dev")) {
    Get-ChildItem -LiteralPath $OutDir -Recurse -Force -Filter $junk -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
}

$baseSize = (Get-ChildItem -LiteralPath (Join-Path $OutDir "base") -Recurse -File | Measure-Object Length -Sum).Sum
$appSize = (Get-ChildItem -LiteralPath (Join-Path $OutDir "app") -Recurse -File | Measure-Object Length -Sum).Sum
"已生成拆分发布目录：{0}" -f $OutDir
"  base\漫嵌（静态资源，约 {0:N1} MB）：Extension\runtime + model\ocr\models + model\ocr\yuzumarker-fontdetection + model\repair\lama-manga.safetensors + model\text-detection 权重 + Fonts" -f ($baseSize / 1MB)
"  app\漫嵌（程序代码，约 {0:N1} MB）：Extension 其余文件 + CSXS\manifest.xml + 使用说明.txt + 漫嵌签名.reg" -f ($appSize / 1MB)
"打包示例（在 base / app 目录内分别执行）："
"  7z a -t7z -mx=5 -v1450m ManQian-base-<版本>.7z 漫嵌"
"  7z a -t7z -mx=5 ManQian-app-<版本>.7z 漫嵌"
"用户先解压 base 分卷（.001）得到 漫嵌 文件夹，再把 app 压缩包解压到同一目录覆盖，即可更新程序代码。"
