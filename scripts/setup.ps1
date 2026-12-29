# 開発環境のセットアップ（Windows）
#
# fnm、Node.js、npm、ライブラリを導入する。再実行しても問題ない。
# 使い方： powershell -ExecutionPolicy Bypass -File scripts/setup.ps1
#
# - Node.js の版：.node-version
# - npm の版：package.json の devEngines.packageManager.version
#
# MEMO: Windows PowerShell 5.1 で日本語が文字化けしないよう、BOM付き UTF-8 で保存すること

$ErrorActionPreference = "Stop"

# 外部コマンドが失敗していた場合に、処理を中断する
function Assert-LastExitCode([string]$message) {
  if ($LASTEXITCODE -ne 0) {
    throw "$message（終了コード：$LASTEXITCODE）"
  }
}

$startDir = Get-Location
try {
  Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)

  $nodeVersion = (Get-Content -LiteralPath ".node-version" -Raw).Trim()
  $package = Get-Content -LiteralPath "package.json" -Raw -Encoding UTF8 | ConvertFrom-Json
  $npmVersion = $package.devEngines.packageManager.version

  # 競合する可能性があるバージョン管理ツールは、警告だけ行う（自動では削除しない）
  foreach ($tool in @("volta", "nodist", "nvm")) {
    if (Get-Command $tool -ErrorAction SilentlyContinue) {
      Write-Warning "$tool が見つかりました。fnm と競合する場合は、アンインストールしてください。"
    }
  }

  Write-Host "[1/5] fnm を確認します。"
  if (-not (Get-Command fnm -ErrorAction SilentlyContinue)) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
      throw "winget が見つかりません。fnm を手動でインストールしてから、再実行してください。"
    }
    winget install --id Schniz.fnm --exact --source winget
    Assert-LastExitCode "fnm のインストールに失敗しました。"

    # インストールで追加された PATH を、このプロセスに反映する
    $env:Path = @(
      $env:Path
      [Environment]::GetEnvironmentVariable("Path", "Machine")
      [Environment]::GetEnvironmentVariable("Path", "User")
    ) -join ";"
    if (-not (Get-Command fnm -ErrorAction SilentlyContinue)) {
      throw "fnm をインストールしましたが、見つかりません。ターミナルを開き直して、再実行してください。"
    }
  }

  Write-Host "[2/5] PowerShell のプロファイルを確認します。"
  $hasFnmInit = (Test-Path -LiteralPath $PROFILE) -and
    (Select-String -LiteralPath $PROFILE -Pattern "^\s*fnm env" -Quiet)
  if ($hasFnmInit) {
    Write-Host "  fnm の初期化は設定済みです。"
  } else {
    New-Item -ItemType Directory -Path (Split-Path -Parent $PROFILE) -Force | Out-Null
    # MEMO: 既存の最終行に改行がない場合に備え、先頭にも改行を入れる
    Add-Content -LiteralPath $PROFILE -Value "`r`nfnm env --use-on-cd | Out-String | Invoke-Expression"
    Write-Host "  fnm の初期化を追記しました：$PROFILE"
  }

  # このスクリプトは Bypass で実行されるため、普段のターミナルに適用される実行ポリシーを確認する
  $policy = Get-ExecutionPolicy -List |
    Where-Object { $_.Scope -ne "Process" -and $_.ExecutionPolicy -ne "Undefined" } |
    Select-Object -First 1
  if (-not $policy -or $policy.ExecutionPolicy -in @("Restricted", "AllSigned")) {
    Write-Warning "現在の実行ポリシーでは、プロファイルが読み込まれず、fnm が有効になりません。次のコマンドを実行してください。"
    Write-Warning "  Set-ExecutionPolicy -Scope CurrentUser RemoteSigned"
  }

  Write-Host "[3/5] Node.js $nodeVersion を導入します。"
  fnm env | Out-String | Invoke-Expression
  fnm install $nodeVersion
  Assert-LastExitCode "Node.js のインストールに失敗しました。"
  fnm use $nodeVersion
  Assert-LastExitCode "Node.js の切り替えに失敗しました。"

  Write-Host "[4/5] npm $npmVersion を導入します。"
  if ((npm --version) -eq $npmVersion) {
    Write-Host "  導入済みです。"
  } else {
    npm install --global "npm@$npmVersion"
    Assert-LastExitCode "npm のインストールに失敗しました。"
  }

  Write-Host "[5/5] ライブラリをインストールします。"
  npm ci
  Assert-LastExitCode "ライブラリのインストールに失敗しました。RST や npm run app:dev を実行中の場合は、終了してから再実行してください。"

  Write-Host ""
  Write-Host "セットアップが完了しました。（Node.js $(node --version)、npm $(npm --version)）"
  Write-Host "新しいターミナルを開いてから、開発を始めてください。"
} catch {
  Write-Host "セットアップを中断しました：$($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  Set-Location -LiteralPath $startDir
}
