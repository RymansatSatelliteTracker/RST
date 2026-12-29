#!/usr/bin/env bash
#
# 開発環境のセットアップ（Mac）
#
# fnm、Node.js、npm、ライブラリを導入する。再実行しても問題ない。
# 使い方： bash scripts/setup.sh
#
# - Node.js の版：.node-version
# - npm の版：package.json の devEngines.packageManager.version
#
# MEMO: 改行コードは LF で保存すること

set -euo pipefail
trap 'echo "セットアップを中断しました。直前のメッセージを確認してください。" >&2' ERR

cd "$(dirname "$0")/.."

NODE_VERSION="$(tr -d '[:space:]' < .node-version)"

# 競合する可能性があるバージョン管理ツールは、警告だけ行う（自動では削除しない）
for tool in volta nodebrew; do
  if command -v "$tool" > /dev/null; then
    echo "警告：$tool が見つかりました。fnm と競合する場合は、アンインストールしてください。"
  fi
done

echo "[1/5] fnm を確認します。"
if ! command -v fnm > /dev/null; then
  if ! command -v brew > /dev/null; then
    echo "Homebrew が見つかりません。Homebrew か fnm をインストールしてから、再実行してください。" >&2
    exit 1
  fi
  brew install fnm
fi

echo "[2/5] シェルの設定ファイルを確認します。"
ZSHRC="${ZDOTDIR:-$HOME}/.zshrc"
if grep -Eq '^[^#]*fnm env' "$ZSHRC" 2> /dev/null; then
  echo "  fnm の初期化は設定済みです。"
else
  # MEMO: 既存の最終行に改行がない場合に備え、先頭にも改行を入れる
  printf '\neval "$(fnm env --use-on-cd)"\n' >> "$ZSHRC"
  echo "  fnm の初期化を追記しました：$ZSHRC"
fi

echo "[3/5] Node.js $NODE_VERSION を導入します。"
eval "$(fnm env --shell bash)"
fnm install "$NODE_VERSION"
fnm use "$NODE_VERSION"

NPM_VERSION="$(node -p 'require("./package.json").devEngines.packageManager.version')"
echo "[4/5] npm $NPM_VERSION を導入します。"
if [ "$(npm --version)" = "$NPM_VERSION" ]; then
  echo "  導入済みです。"
else
  npm install --global "npm@$NPM_VERSION"
fi

echo "[5/5] ライブラリをインストールします。"
npm ci

echo
echo "セットアップが完了しました。（Node.js $(node --version)、npm $(npm --version)）"
echo "新しいターミナルを開いてから、開発を始めてください。"
