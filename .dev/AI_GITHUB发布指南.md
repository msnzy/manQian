# 漫嵌（ManQian）· AI 提交与发布指南

> 面向接手本项目的 AI / 开发者。按本文从上到下执行即可把工作区修改提交到 GitHub，并生成新版本的 Release 安装包。
> 仓库：`https://github.com/msnzy/manQian`（分支 `main`）
> 当前发布版本：`1.2`

---

## 0. 目录与角色

| 目录 | 用途 | 是否直接 git 操作 |
|---|---|---|
| `%USERPROFILE%\Desktop\漫嵌` | 工作区，日常改代码、测试、热更新 | **否**（没有 `.git`） |
| `%USERPROFILE%\Desktop\manQian_fix` | 发布仓库克隆，用于同步、提交、推送 | 是 |
| `%APPDATA%\Adobe\CEP\extensions\漫嵌` | Photoshop 实际安装目录，用 `hot-update.js` 同步 | 否 |

凭据：本机 git credential manager 已保存 GitHub HTTPS 凭据，**不要**在文档、代码、提交信息里写入 token。

```powershell
$cred = "protocol=https`nhost=github.com`n`n" | git credential fill 2>$null
$token = ($cred | Where-Object { $_ -like 'password=*' }) -replace '^password=',''
```

PowerShell 5.1 注意：
- 不支持 `&&`、`||`、三元 `?:`，用分号或 `if`。
- 本机 `Remove-Item` 有包装函数，删除请用 `Remove-Item -LiteralPath "具体路径" -Recurse -Force`，不要管道传对象。
- 写入中文文本统一 `-Encoding UTF8`。

---

## 1. 修改前必须遵守的项目约束

- **Photoshop CEP 11 / Chromium 88**：面板 JS 只能纯 ES5（`var`、`function`；禁止 `let/const/=>/模板字符串/class/解构/默认参数`）。
- **不新增需求外功能**；改动尽量小、聚焦。
- **插件数据统一放 `<插件目录>\data`**，不要写 `%APPDATA%\fonttags`。
- **不透露个人信息**：用户名、私人路径、署名不要出现在仓库、Release、提交信息；GitHub 提交者统一 `msnzy`。
- **字体名称**读取字体文件真实名称（`font.displayName` 等）。
- **测试硬约束**：`Extension/js/main.js` 必须小于 7200 行（`test_main_js_split_modules`）；新增代码优先拆到 `tags.js`、`ui.js` 等模块。
- **标签大类模型**：默认大类 语言(`la`) / 厂商(`vendor`) / 自定义(`us`)；`Fonts.json` 按大类字段存 `tags`，不要写回旧字段（只保留迁移读取）。
- **拖动效果**：主页字体/字体组拖动、标签分类拖动保持现有"原标签隐藏占位 + FLIP 动画"效果，不要随意重写。
- **改名类 UI**：不能改变面板宽高或把下方元素挤动。

---

## 2. 修改代码后的验证

在 `%USERPROFILE%\Desktop\漫嵌` 执行：

```powershell
cd "$env:USERPROFILE\Desktop\漫嵌"
powershell -NoProfile -ExecutionPolicy Bypass -File .dev\dev\run-tests.ps1
```

必须看到：

```text
ALL_TESTS_PASSED
```

需要时追加冒烟/服务测试：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .dev\dev\run-tests.ps1 -Smoke
```

成功后热更新到安装目录：

```powershell
& "C:\Users\$env:USERNAME\.cherrystudio\bin\bun.exe" .dev\dev\hot-update.js
```

说明：`bun` 不在 PATH 时使用上面的完整路径；若机器没有该路径，改用系统已安装的 `bun` / `node` 执行 `.dev\dev\hot-update.js` 均可。

---

## 3. 同步工作区到发布仓库

只有工作区改了，克隆仓库不会自动更新，需要手动同步。**不要**把运行时、模型权重、字体库、临时文件带进 git（`.gitignore` 已忽略大文件，但 robocopy 阶段跳过可节省时间）。

```powershell
$src = "$env:USERPROFILE\Desktop\漫嵌\Extension"
$dst = "$env:USERPROFILE\Desktop\manQian_fix\Extension"
robocopy $src $dst /MIR /MT:16 /R:1 /W:1 /NFL /NDL /NJH /NJS /NP `
  /XD runtime __pycache__ .cache demo_fonts `
  /XF *.safetensors .hotreload .hotreload-dev Thumbs.db | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy failed $LASTEXITCODE" }
```

同步测试与开发文档（`.dev` 里的 `测试/`、`问题/` 是本地资料，不要复制）：

```powershell
$work = "$env:USERPROFILE\Desktop\漫嵌"
$repo = "$env:USERPROFILE\Desktop\manQian_fix"
robocopy "$work\.dev\tests" "$repo\.dev\tests" /MIR /MT:8 /R:1 /W:1 /NFL /NDL /NJH /NJS /NP /XD __pycache__
robocopy "$work\.dev\dev"   "$repo\.dev\dev"   /MIR /MT:8 /R:1 /W:1 /NFL /NDL /NJH /NJS /NP /XD __pycache__
Copy-Item "$work\使用说明.txt" "$repo\使用说明.txt" -Force
Copy-Item "$work\README.md"    "$repo\README.md"    -Force
```

同步后检查，确认没有临时垃圾：

```powershell
cd "$env:USERPROFILE\Desktop\manQian_fix"
git status --short
```

不要提交：`.dev/dev/e2e/`、`.dev/tests/_sop_backup/`、`_info_chips_preview*.png`、任何 `_tmp_*`、`data/`、`.debug`、`.hotreload*`；看到就删掉。

---

## 4. 修改版本文案

每次发新版，把工作区和发布仓库两处同步改成新版本号：

- `README.md` 中的 `ManQian-app-<版本>.7z`、`ManQian-base-<版本>.7z.001/.002`
- `使用说明.txt` 中同样的包名列表

```powershell
$ver = "1.3"   # 按需修改
foreach ($root in @("$env:USERPROFILE\Desktop\漫嵌", "$env:USERPROFILE\Desktop\manQian_fix")) {
  foreach ($f in @("README.md", "使用说明.txt")) {
    $p = Join-Path $root $f
    $c = Get-Content $p -Raw -Encoding UTF8
    $c = $c -replace 'ManQian-(app|base)-\d+\.\d+\.7z', "ManQian-`$1-$ver.7z"
    Set-Content $p $c -Encoding UTF8 -NoNewline
  }
}
```

需要时再检查 `Extension/CSXS/manifest.xml` 与 `CSXS/manifest.xml`（历史发布并未强制同步这里的内部版本号，只有明确要求才改）。

---

## 5. 提交并推送 GitHub

远程可能在两次发布之间有别人提交，**先 fetch + rebase 再推**：

```powershell
cd "$env:USERPROFILE\Desktop\manQian_fix"
git fetch origin
git rebase origin/main
```

如有冲突，优先保留远程最新 README 改动，再合入本次版本修改；不要让版本号回退。

```powershell
git add -A
git -c user.name=msnzy -c user.email=msnzy@users.noreply.github.com commit -m "漫嵌 v$ver"
git push origin HEAD:main
git tag -f "v$ver"
git push -f origin "v$ver"
```

注意：
- 提交者必须是 `msnzy`，不要用本机真实姓名/邮箱。
- 已经创建过同名 tag 时需要 `git tag -f` / `git push -f` 指向最新发布提交。

---

## 6. 生成发布包

依据 v1.1 / v1.2 的拆分发布模式：

- `base`：Python 运行时、OCR/字体识别模型、LaMa、布局模型权重、Fonts 字体库（大文件，分卷）
- `app`：面板代码、JS/JSX、Python 服务脚本、配置文件、说明、签名 reg（小包，日常更新）

```powershell
cd "$env:USERPROFILE\Desktop\漫嵌"
powershell -NoProfile -ExecutionPolicy Bypass -File .dev\dev\package-release.ps1 -Split -OutDir "$env:USERPROFILE\Desktop\漫嵌_Release"
```

压缩（7z 安装路径因机器而异，示例为本机路径）：

```powershell
$z = "C:\Program Files\NVIDIA Corporation\NVIDIA App\7z.exe"
cd "$env:USERPROFILE\Desktop\漫嵌_Release\app"
& $z a -t7z -mx=5 "ManQian-app-$ver.7z" "漫嵌"

cd "$env:USERPROFILE\Desktop\漫嵌_Release\base"
& $z a -t7z -mx=5 -v1450m "ManQian-base-$ver.7z" "漫嵌"
```

要求：
- 顶层目录必须是解压后的 `漫嵌/`（含 `Extension/`、`Fonts/`、`CSXS/manifest.xml`、`使用说明.txt`、`漫嵌签名.reg`）。
- base 分卷使用 `-v1450m`，保证单卷低于 GitHub 2GB 单文件限制。
- 包内不能有 `.debug`、`.hotreload*`、`__pycache__`、`data/`、临时脚本/截图。

---

## 7. 创建 GitHub Release 并上传资产

先创建 Release（版本页标题用 `v<版本>`）：

```powershell
$ver = "1.3"
$cred = "protocol=https`nhost=github.com`n`n" | git credential fill 2>$null
$token = ($cred | Where-Object { $_ -like 'password=*' }) -replace '^password=',''
$headers = @{
  Authorization   = "Bearer $token"
  'User-Agent'    = 'manQian-release'
  'Content-Type'  = 'application/json; charset=utf-8'
}
$releaseBody = @{
  tag_name   = "v$ver"
  name       = "v$ver"
  draft      = $false
  prerelease = $false
  body       = "漫嵌 v$ver`n`n- 本次更新内容"
} | ConvertTo-Json -Depth 4
$release = Invoke-RestMethod -Uri 'https://api.github.com/repos/msnzy/manQian/releases' -Method Post -Headers $headers -Body ([Text.Encoding]::UTF8.GetBytes($releaseBody))
$release.id
```

上传资产（curl 以流式上传，避免大文件占内存）：

```powershell
$releaseId = 123456789  # 上一步得到的 id
$releaseDir = "$env:USERPROFILE\Desktop\漫嵌_Release"
$files = @(
  "$releaseDir\app\ManQian-app-$ver.7z",
  "$releaseDir\base\ManQian-base-$ver.7z.001",
  "$releaseDir\base\ManQian-base-$ver.7z.002"
)
foreach ($f in $files) {
  $name = Split-Path $f -Leaf
  $url = "https://uploads.github.com/repos/msnzy/manQian/releases/$releaseId/assets?name=$name"
  & curl.exe -sS -X POST `
    -H "Authorization: Bearer $token" `
    -H "User-Agent: manQian-release" `
    -H "Content-Type: application/octet-stream" `
    --data-binary "@$f" $url | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "upload failed: $name" }
  Write-Host "uploaded $name"
}
```

如果 base 分卷不止 2 个（`.003`、`.004`…），`files` 数组要全部列上。

验证：

```powershell
$verifyHeaders = @{ Authorization = "Bearer $token"; 'User-Agent' = 'manQian-release' }
$r = Invoke-RestMethod -Uri "https://api.github.com/repos/msnzy/manQian/releases/tags/v$ver" -Headers $verifyHeaders
$r.assets | Select-Object name, size, state | Format-Table -AutoSize
$r.html_url
```

确认所有资产 `state = uploaded`，且大小与本地文件一致。

---

## 8. 发布完成检查清单

- [ ] 工作区测试 `ALL_TESTS_PASSED`
- [ ] 已运行 `hot-update.js`（如改了 JS/CSS/JSX）
- [ ] 发布仓库 `git status` 干净，没有临时文件
- [ ] `git log -1` 提交信息为 `漫嵌 v<版本>`
- [ ] `main` 与 tag `v<版本>` 均已推送
- [ ] `README.md` / `使用说明.txt` 的包名已更新到新版本
- [ ] base / app 压缩包顶层为 `漫嵌/`
- [ ] Release 资产名称、大小、状态正确
- [ ] 没有上传模型权重、运行时、私有数据、个人信息

---

## 9. 常见问题

| 现象 | 处理 |
|---|---|
| `git push` 被拒绝（remote contains work） | `git fetch origin` → `git rebase origin/main` 后重推 |
| tag 已存在 / 指向旧提交 | `git tag -f vX.Y` → `git push -f origin vX.Y` |
| PowerShell 报 `ParameterBindingException` 删除失败 | 使用 `Remove-Item -LiteralPath ... -Recurse -Force` |
| `robocopy` 退出码 1~7 | 正常（有文件复制）；`>= 8` 才是失败 |
| Release 上传 1.5GB 分卷失败/超时 | 确认网络稳定，可重试同一资产上传；不要改 base 分卷文件名 |
| 忘记跳过 `demo_fonts` 或 `*.safetensors` | 仓库 `.gitignore` 已忽略，但提交前仍检查 `git status` |
