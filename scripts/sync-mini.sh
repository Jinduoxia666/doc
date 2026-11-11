#!/bin/bash
# 本机是文档源；mini-100 上的登录和分享记录不被日常同步覆盖。
set -euo pipefail
cd "$(dirname "$0")/.."

lock="${TMPDIR:-/tmp}/doc-sync-mini.lock"
if ! mkdir "$lock" 2>/dev/null; then
  echo '已有同步任务在运行，请稍后重试。' >&2
  exit 1
fi
changes=$(mktemp)
trap 'rm -f "$changes"; rmdir "$lock"' EXIT

# macOS openrsync 的归档模式会刷新未修改文件的属性，触发 Vite 重启。
# 以内容校验和判断变化，不同步时间/权限，只有正文变化才触发热更新。
args=(-rlcz --delete --itemize-changes)
case "${1:-}" in
  '') ;;
  --dry-run) args+=(--dry-run) ;;
  *) echo '用法: bash scripts/sync-mini.sh [--dry-run]' >&2; exit 1 ;;
esac

SSH=(/usr/bin/ssh -o BatchMode=yes -o ConnectTimeout=8 -o ServerAliveInterval=10 -o ServerAliveCountMax=2)
REMOTE_ROOT=/Users/jdx/code/www/doc

# 先把网页上在线编辑过的文档拉回本机，否则下面的推送会覆盖掉。
# mini-100 每次网页保存会在 .web-edits.tsv 记一行「路径<TAB>修改前哈希」：
#   本机文件仍是修改前的版本 → 用网页版本覆盖本机
#   本机也改过（冲突）→ 本机优先，网页版本另存到 .web-edits/conflicts/ 供手动合并
pending=$("${SSH[@]}" mini-100 "cat $REMOTE_ROOT/.web-edits.tsv 2>/dev/null || true")
if [[ -n "$pending" ]]; then
  if [[ "${1:-}" == --dry-run ]]; then
    echo '待拉回的网页编辑：'
    printf '%s\n' "$pending" | cut -f1
  else
    remote_file=$(mktemp)
    while IFS=$'\t' read -r doc base; do
      [[ -n "$doc" && "$doc" == *.md && "$doc" != *..* ]] || continue
      "${SSH[@]}" -n mini-100 "cat $REMOTE_ROOT/docs/$(printf '%q' "$doc")" >"$remote_file" || continue
      remote_hash=$(shasum -a 256 "$remote_file" | cut -d' ' -f1)
      local_hash=$( [[ -f "docs/$doc" ]] && shasum -a 256 "docs/$doc" | cut -d' ' -f1 || true)
      if [[ "$local_hash" == "$remote_hash" ]]; then
        :
      elif [[ "$local_hash" == "$base" ]]; then
        cp "$remote_file" "docs/$doc"
        echo "已拉回网页编辑：$doc"
      else
        conflict=".web-edits/conflicts/${doc//\//__}.$(date +%Y%m%d-%H%M%S).md"
        mkdir -p .web-edits/conflicts
        cp "$remote_file" "$conflict"
        echo "冲突：$doc 本机和网页都改过，保留本机版本，网页版本另存为 $conflict" >&2
      fi
    done <<<"$pending"
    rm -f "$remote_file"
    # 只删掉已处理的记录，处理期间新的网页保存会留到下次
    printf '%s\n' "$pending" | "${SSH[@]}" mini-100 "cd $REMOTE_ROOT && [ -f .web-edits.tsv ] && grep -vxFf /dev/stdin .web-edits.tsv >.web-edits.tsv.new; mv -f .web-edits.tsv.new .web-edits.tsv 2>/dev/null; [ -s .web-edits.tsv ] || rm -f .web-edits.tsv"
  fi
fi

/usr/bin/rsync "${args[@]}" \
  -e "${SSH[*]}" \
  --exclude='/.git/' --exclude='/node_modules/' --exclude='/.pm2/' \
  --exclude='.DS_Store' --exclude='/docs/.vitepress/cache/' \
  --exclude='/docs/.vitepress/dist/' --exclude='/docs/.vitepress/.temp/' \
  --exclude='*.timestamp-*.mjs' \
  --exclude='/.auth.json' --exclude='/.shares.json*' \
  --exclude='/.web-edits.tsv*' --exclude='/.web-edits.tmp' --exclude='/.web-edits/' \
  ./ mini-100:/Users/jdx/code/www/doc/ >"$changes"
cat "$changes"
if [[ "${1:-}" == --dry-run ]]; then exit 0; fi

# 正文由 VitePress 热更新；状态写在 node_modules 内，失败后再次执行仍会重试。
/usr/bin/ssh -o BatchMode=yes -o ConnectTimeout=8 \
  -o ServerAliveInterval=10 -o ServerAliveCountMax=2 mini-100 /bin/bash -s <<'REMOTE'
set -euo pipefail
cd /Users/jdx/code/www/doc
export PATH=/Users/jdx/.nvm/versions/node/v22.22.2/bin:/usr/bin:/bin
deps=$(shasum package.json package-lock.json)
runtime=$(shasum site.json ecosystem.config.cjs scripts/*)
restart=false
if [[ ! -x node_modules/.bin/vitepress || "$deps" != "$(cat node_modules/.doc-deps 2>/dev/null || true)" ]]; then
  npm ci --no-audit --no-fund
  printf '%s\n' "$deps" >node_modules/.doc-deps
  restart=true
fi
if [[ "$restart" == true || "$runtime" != "$(cat node_modules/.doc-runtime 2>/dev/null || true)" ]]; then
  launchctl kickstart -k gui/501/com.jdx.doc
  printf '%s\n' "$runtime" >node_modules/.doc-runtime
fi
REMOTE
