# 漫嵌自动化测试入口（位于隐藏开发目录 .dev/dev）：Python 单元测试 + 无头浏览器 JS 逻辑测试；-Smoke 追加三服务真实冒烟测试
param([switch]$Smoke)
$ErrorActionPreference = "Stop"
$devRoot = Split-Path -Parent $PSScriptRoot
$root = Split-Path -Parent $devRoot
$program = Join-Path $root "Extension"
$rt = Join-Path $program "runtime\python"
$py = Join-Path $rt "python.exe"
if (-not (Test-Path -LiteralPath $py)) { throw "未找到内置运行时：$py" }

$env:PYTHONHOME = $rt
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"
$env:PYTHONNOUSERSITE = "1"
$env:PYTHONDONTWRITEBYTECODE = "1"
$env:HF_HUB_OFFLINE = "1"
$env:TRANSFORMERS_OFFLINE = "1"
Remove-Item Env:PYTHONPATH -ErrorAction SilentlyContinue

"=== 静态检查（lint） ==="
& $py -X utf8 (Join-Path $PSScriptRoot "lint.py")
if ($LASTEXITCODE -ne 0) { throw "静态检查失败（ES6+ 语法 / 全局函数重名 / 引用文件缺失）" }

"=== Python 单元测试 ==="
& $py -X utf8 (Join-Path $devRoot "tests\test_core.py")
if ($LASTEXITCODE -ne 0) { throw "Python 单元测试失败" }

if ($Smoke) {
    "=== 本地服务冒烟测试 ==="
    & $py -X utf8 (Join-Path $devRoot "tests\smoke_services.py")
    if ($LASTEXITCODE -ne 0) { throw "本地服务冒烟测试失败" }
}

"=== JS 逻辑测试（无头浏览器） ==="
$browser = $null
foreach ($p in @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
)) {
    if (Test-Path -LiteralPath $p) { $browser = $p; break }
}
if ($browser) {
    function Invoke-HeadlessPage([string]$pageName, [int]$budgetMs, [string]$label) {
        $page = Join-Path $devRoot ("tests\" + $pageName)
        $url = ([System.Uri]$page).AbsoluteUri
        $outFile = Join-Path $env:TEMP ("ft_" + $pageName + "_out.html")
        $errFile = Join-Path $env:TEMP ("ft_" + $pageName + "_err.txt")
        $prof = Join-Path $env:TEMP ("ft_" + $pageName + "_profile")
        $domArgs = @("--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
            "--allow-file-access-from-files", "--user-data-dir=$prof", "--virtual-time-budget=$budgetMs", "--dump-dom", $url)
        $proc = Start-Process -FilePath $browser -ArgumentList $domArgs -RedirectStandardOutput $outFile -RedirectStandardError $errFile -PassThru -WindowStyle Hidden
        $proc.WaitForExit(90000) | Out-Null
        $dom = Get-Content -LiteralPath $outFile -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
        if ($dom -match '<pre id="out">([\s\S]*?)</pre>') {
            $text = [System.Net.WebUtility]::HtmlDecode($Matches[1]).Trim()
            $text
            if ($text -notmatch 'RESULT ALL_PASS') { throw ($label + "失败") }
        } else {
            throw ("无头浏览器未输出测试结果：" + $browser)
        }
    }
    Invoke-HeadlessPage "js_logic_test.html" 8000 "JS 逻辑测试"
    "=== 面板冒烟测试（无头浏览器加载 index.html） ==="
    Invoke-HeadlessPage "panel_smoke.html" 12000 "面板冒烟测试"
} else {
    "未找到 Chrome/Edge，跳过 JS 逻辑测试"
}
"ALL_TESTS_PASSED"
