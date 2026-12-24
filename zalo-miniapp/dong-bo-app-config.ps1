# dong-bo-app-config.ps1
# Dong bo app-config.json goc voi ban build moi nhat (zalo-miniapp).
# Chay tai thu muc goc project zalo-miniapp, SAU khi da chay: npm run build
# Script lam 3 viec:
#   1) Lam moi www tu dist vua build (xoa www cu, chep dist -> www).
#   2) Doc danh sach tep that trong www -> thay 3 danh sach listSyncJS /
#      listAsyncJS / listCSS trong app-config.json goc (giu nguyen phan con lai).
#   3) Kiem tra moi tep da khai deu ton tai trong www; thieu tep nao thi
#      bao loi do va dung lai (khong deploy duoc ban hong).

$ErrorActionPreference = 'Stop'

$root = $PSScriptRoot
if (-not $root) { $root = (Get-Location).Path }

$distDir   = Join-Path $root 'dist'
$wwwDir    = Join-Path $root 'www'
$cfgPath   = Join-Path $root 'app-config.json'
$indexHtml = Join-Path $distDir 'index.html'

# --- Kiem tra dau vao -------------------------------------------------------
if (-not (Test-Path $indexHtml)) {
    Write-Host "LOI: khong thay dist\index.html. Hay chay 'npm run build' truoc." -ForegroundColor Red
    exit 1
}
if (-not (Test-Path $cfgPath)) {
    Write-Host "LOI: khong thay app-config.json o goc project. Hay cd dung thu muc zalo-miniapp." -ForegroundColor Red
    exit 1
}

# --- Buoc 1: lam moi www tu dist --------------------------------------------
if (Test-Path $wwwDir) { Remove-Item $wwwDir -Recurse -Force }
Copy-Item $distDir $wwwDir -Recurse
Write-Host "Da lam moi www tu dist."

# --- Buoc 2: doc danh sach tep that trong www --------------------------------
$html = Get-Content (Join-Path $wwwDir 'index.html') -Raw

# Entry chinh (sync) = tep .module.js duoc index.html nap bang the script
$syncMatches = [regex]::Matches($html, 'assets/[^"]+\.module\.js')
$sync = @()
foreach ($m in $syncMatches) { if ($sync -notcontains $m.Value) { $sync += $m.Value } }

# CSS = tep .css duoc index.html nap
$cssMatches = [regex]::Matches($html, 'assets/[^"]+\.css')
$css = @()
foreach ($m in $cssMatches) { if ($css -notcontains $m.Value) { $css += $m.Value } }

# Async = moi .module.js con lai trong www\assets
$allModules = Get-ChildItem (Join-Path $wwwDir 'assets') -Filter '*.module.js' | ForEach-Object { 'assets/' + $_.Name }
$async = @($allModules | Where-Object { $sync -notcontains $_ } | Sort-Object)

if ($sync.Count -eq 0) {
    Write-Host "LOI: index.html khong tro toi .module.js nao. Ban build bat thuong, dung lai." -ForegroundColor Red
    exit 1
}

# --- Buoc 3: thay 3 danh sach trong app-config goc (giu nguyen phan con lai) --
$cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
$cfg.listSyncJS  = $sync
$cfg.listAsyncJS = $async
$cfg.listCSS     = $css
$json = $cfg | ConvertTo-Json -Depth 20
[System.IO.File]::WriteAllText($cfgPath, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "Da cap nhat app-config.json:"
Write-Host "  listSyncJS : $($sync -join ', ')"
Write-Host "  listAsyncJS: $($async -join ', ')"
Write-Host "  listCSS    : $($css -join ', ')"

# --- Buoc 4: kiem moi tep da khai deu ton tai trong www ----------------------
$missing = @()
foreach ($f in ($sync + $async + $css)) {
    if (-not (Test-Path (Join-Path $wwwDir $f))) { $missing += $f }
}
if ($missing.Count -gt 0) {
    Write-Host "LOI: cac tep khai trong app-config KHONG co trong www:" -ForegroundColor Red
    foreach ($f in $missing) { Write-Host "  - $f" -ForegroundColor Red }
    Write-Host "Dung lai: build lai roi chay lai script nay truoc khi deploy." -ForegroundColor Red
    exit 1
}

Write-Host "OK: moi tep da khai deu co trong www. Gio chay duoc: zmp deploy --existing" -ForegroundColor Green
