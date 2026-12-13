<#
.SYNOPSIS
  启动一个可被 bsk 驱动的 Edge：独立 profile + CDP 端口 + 运行时装载的未打包扩展。

.DESCRIPTION
  为什么不用 --load-extension：
  Edge/Chrome 137+ 起，--load-extension 装载的扩展会被打上
  disable_reasons = [16777216]（0x1000000 = DISABLE_UNSUPPORTED_DEVELOPER_EXTENSION），
  除非 profile 里开发者模式已打开。而开发者模式存在 Default\Secure Preferences 里、
  受 MAC 保护 —— 用 Preferences 手改 developer_mode:true 重启即被抹回 undefined，
  删掉 disable_reasons 重启也会被写回。外部改不动。

  可行路径（实测）：带 --enable-unsafe-extension-debugging 启动，再用 CDP 的
  Extensions.loadUnpacked 在运行时装载。这条路不依赖开发者模式。
  之后跑 bootstrap-browser.mjs 完成装载 + cookie 注入。

.PARAMETER ProfileDir
  profile 目录。必须是没被这个扩展 ID 拉黑过的（老 profile 会记成黑名单，
  打开 chrome-extension://<id>/ 返回 ERR_BLOCKED_BY_CLIENT）。

.EXAMPLE
  .\launch-edge.ps1                     # 默认直接开抖音上传页
  .\launch-edge.ps1 -StartUrl ""         # 只要浏览器，不开标签页
  .\launch-edge.ps1 -ProfileDir "$env:USERPROFILE\.dsh\skills\douyin-auto-publish\state\edge-profile"
#>
param(
  # 留空 = 用本 skill 自己的 state 目录（跟 skill 一起搬，不散落到别的盘）。
  [string]$ProfileDir = "",
  [int]$Port = 9311,
  # 留空 = 直接开上传页（少一步手工导航）。传 "" 则不开标签页。
  [string]$StartUrl = "https://creator.douyin.com/creator-micro/content/upload",
  [switch]$KeepTabs
)

# profile 目录：默认 = <skill>stateedge-profile；统一解析成绝对路径
if ([string]::IsNullOrWhiteSpace($ProfileDir)) {
  $ProfileDir = Join-Path $PSScriptRoot "..\state\edge-profile"
}
$ProfileDir = [System.IO.Path]::GetFullPath($ProfileDir)

$Edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if (-not (Test-Path $Edge)) { $Edge = "C:\Program Files\Microsoft\Edge\Application\msedge.exe" }
if (-not (Test-Path $Edge)) { throw "Edge not found" }

if (-not (Test-Path $ProfileDir)) { New-Item -ItemType Directory -Path $ProfileDir -Force | Out-Null }

# 已在跑就不重复起（--type= 是子进程，排除掉）
$running = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" |
           Where-Object { $_.CommandLine -match [regex]::Escape($ProfileDir) -and $_.CommandLine -notmatch '--type=' }
if ($running) {
  Write-Host "[edge] 已在运行 PID $($running.ProcessId)，跳过启动"
  exit 0
}

$edgeArgs = @(
  "--remote-debugging-port=$Port"
  "--user-data-dir=$ProfileDir"
  "--no-first-run"
  "--no-default-browser-check"
  "--disable-features=msEdgeFirstRunExperience,msEdgeSyncConfirmation"
  "--enable-unsafe-extension-debugging"   # CDP Extensions.loadUnpacked 的前提
  "--new-window"
)
# 只有真给了 URL 才追加：不带位置参数时 Edge 自己开 about:blank，那不是我们要的效果
if (-not [string]::IsNullOrWhiteSpace($StartUrl)) { $edgeArgs += $StartUrl }

Start-Process -FilePath $Edge -ArgumentList $edgeArgs
Write-Host "[edge] 已启动 profile=$ProfileDir port=$Port"

for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 500
  try {
    $v = Invoke-RestMethod "http://127.0.0.1:$Port/json/version" -TimeoutSec 2
    Write-Host "[edge] CDP 就绪 $($v.Browser)"
    exit 0
  } catch { }
}
Write-Host "[edge] CDP 未就绪，超时"
exit 1
