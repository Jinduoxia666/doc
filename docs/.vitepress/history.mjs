import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const webId = /^(\d{13})-([a-f0-9]{64})$/
const gitId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

// 网页快照留在服务端的 .web-edits/，不会被本机 rsync --delete 覆盖。
function directory(root, docPath) {
  const key = crypto.createHash('sha256').update(docPath).digest('hex')
  return path.join(root, '.web-edits', 'history', key)
}

function snapshots(dir) {
  try {
    return fs.readdirSync(dir).filter(id => webId.test(id)).sort().reverse()
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

// 在写入正文前先持久化快照。首次编辑或外部修改后，连同被替换的正文一起保留。
export function saveWithHistory(root, docPath, current, currentHash, next, nextHash, replace) {
  const dir = directory(root, docPath)
  fs.mkdirSync(dir, { recursive: true })
  const [last] = snapshots(dir)
  let timestamp = Math.max(Date.now(), last ? Number(last.slice(0, 13)) + 1 : 0)
  function snapshot(buf, hash) {
    const file = path.join(dir, `${timestamp++}-${hash}`)
    const tmp = path.join(dir, '.pending')
    fs.writeFileSync(tmp, buf)
    fs.renameSync(tmp, file)
    return file
  }
  if (!last?.endsWith(`-${currentHash}`)) snapshot(current, currentHash)
  const saved = snapshot(next, nextHash)
  try {
    replace()
  } catch (error) {
    fs.unlinkSync(saved)
    throw error
  }
}

function git(root, args) {
  return run('git', ['--literal-pathspecs', `--git-dir=${path.join(root, '.content.git')}`, ...args], {
    cwd: path.join(root, 'docs'), maxBuffer: 32 * 1024 * 1024,
  })
}

export async function listHistory(root, docPath) {
  const versions = snapshots(directory(root, docPath)).map(id => ({
    id, time: Number(id.slice(0, 13)), source: '网页快照',
  }))
  if (fs.existsSync(path.join(root, '.content.git', 'HEAD'))) {
    // 新建的空仓库尚无 HEAD 提交，--branches 也能正常返回空历史。
    const { stdout } = await git(root, ['log', '--branches', '--no-renames', '--diff-filter=AMT', '--format=%H %ct', '--', docPath])
    for (const line of stdout.trim().split('\n').filter(Boolean)) {
      const [id, seconds] = line.split(' ')
      versions.push({ id, time: Number(seconds) * 1000, source: 'Git 快照' })
    }
  }
  return versions.sort((a, b) => b.time - a.time)
}

export async function readVersion(root, docPath, id) {
  if (webId.test(id)) {
    try {
      return fs.readFileSync(path.join(directory(root, docPath), id), 'utf8')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  } else if (gitId.test(id)) {
    try {
      const { stdout } = await git(root, ['cat-file', 'blob', `${id}:${docPath}`])
      return stdout
    } catch (error) {
      if (error.code !== 128) throw error
    }
  }
  return null
}
