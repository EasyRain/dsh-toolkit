/**
 * file 工具的**写入半边**：write / edit / copy / move / remove / mkdir / stat。
 *
 * 语义参考 dsh-ops 的 `ops_write_file` / `ops_edit_file`（MIT，`Copyright (c) 2026 T-Auto and the
 * dsh-ops contributors`；出处见包根 `THIRD-PARTY-NOTICES.md`），但实现是纯 JS：
 *  - **expectedRevision**（sha256，或 `absent` = 只新建）做 CAS，防止"读到旧内容再覆盖"；
 *  - **原子写**：同目录临时文件 + rename，失败清理，不留半截文件；
 *  - **edit 的 hunk 必须唯一且不重叠**，否则宁可整单失败，也不猜；
 *  - 回执带新 revision / 字节数 / 行数，方便下一步接着 CAS。
 *
 * 编码边界：`write` 只写 UTF-8（可加 BOM）；`edit` 按原编码写回，但 **GB18030 无法编码** ⇒
 * 明确拒绝（先转 UTF-8），绝不在用户不知情时改变文件编码。
 */
import { createHash } from 'node:crypto'
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { decodeBuffer, sniffBom } from './read.js'

const BOM_UTF8 = Buffer.from([0xef, 0xbb, 0xbf])
const BOM_UTF16LE = Buffer.from([0xff, 0xfe])

/**
 * "能读不能原样写回"的编码：除 UTF-8 / UTF-16 外 Node 没有编码器（`TextEncoder` 只会 UTF-8）⇒
 * 编辑这些文件只能整体转成 UTF-8，绝不悄悄改编码。
 */
const LEGACY_ENCODINGS = new Set(['gb18030', 'big5', 'shift_jis', 'euc-kr', 'euc-jp', 'windows-1251', 'iso-8859-1'])

function legacyEncodingOf(decoded) {
    return LEGACY_ENCODINGS.has(decoded.encoding) ? decoded.encoding : null
}

export function sha256(bytes) {
    return createHash('sha256').update(bytes).digest('hex')
}

/** 当前文件的 sha256；不存在返回 null。 */
/**
 * 文件的 sha256（**分块流式**，不整份读进内存）。
 *
 * 照 dsh-ops 0.5.4 的做法：以前 `readFileSync` 整份读，`stat` 一个 2 GB 文件就会先分配 2 GB；
 * 现在固定 1 MB 缓冲循环读，内存恒定，也没有大小上限。也就是 CAS 校验用的 revision。
 */
export function currentRevision(path) {
    let fd
    try {
        fd = openSync(path, 'r')
        const hash = createHash('sha256')
        const buffer = Buffer.allocUnsafe(1024 * 1024)
        for (;;) {
            const read = readSync(fd, buffer, 0, buffer.length, null)
            if (read <= 0) break
            hash.update(buffer.subarray(0, read))
        }
        return hash.digest('hex')
    }
    catch {
        return null
    }
    finally {
        if (fd !== undefined) { try { closeSync(fd) } catch { /* 已关闭 */ } }
    }
}

/**
 * CAS 校验：`expectedRevision` 未给 ⇒ 不校验；`"absent"` ⇒ 必须不存在；否则必须等于当前 sha256。
 * @returns {{ ok: true } | { ok: false, message: string, current?: string|null }}
 */
export function checkRevision(path, expectedRevision) {
    if (expectedRevision === undefined || expectedRevision === null || expectedRevision === '') return { ok: true }
    const exists = existsSync(path)
    if (String(expectedRevision) === 'absent') {
        return exists ? { ok: false, message: 'Expected a new file (absent), but the file already exists; read it first, or pass the current revision', current: currentRevision(path) } : { ok: true }
    }
    const want = String(expectedRevision).trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(want)) {
        return { ok: false, message: `expectedRevision must be a 64-character sha256 or "absent"; got ${JSON.stringify(String(expectedRevision)).slice(0, 80)}` }
    }
    if (!exists) return { ok: false, message: 'Expected to modify by revision, but the file does not exist (use expectedRevision:"absent" to create it)', current: null }
    const current = currentRevision(path)
    if (current !== want) return { ok: false, message: 'CAS failed: the file changed after it was read (revision mismatch); re-read it, then edit again', current }
    return { ok: true }
}

/** 同目录临时文件 + fsync + rename；任何一步失败都清理临时文件。 */
export function atomicWrite(path, bytes, options = {}) {
    const dir = dirname(path)
    if (options.createParents !== false) mkdirSync(dir, { recursive: true })
    const tmp = join(dir, `.${basename(path)}.dsh-toolkit-tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`)
    let fd
    try {
        fd = openSync(tmp, 'wx')
        writeSync(fd, bytes, 0, bytes.length)
        try { fsyncSync(fd) } catch { /* 某些文件系统不支持，忽略 */ }
        closeSync(fd)
        fd = undefined
        renameSync(tmp, path)
    }
    catch (error) {
        if (fd !== undefined) { try { closeSync(fd) } catch { /* 已关闭 */ } }
        try { unlinkSync(tmp) } catch { /* 可能没建出来 */ }
        throw error
    }
}

const asPath = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
const asString = (value) => (typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value))

/** write：整文件写入（UTF-8，可带 BOM）。 */
export function writeFileOp({ path, content, expectedRevision, bom = false, createParents = true }) {
    const check = checkRevision(path, expectedRevision)
    if (check.ok !== true) return { ok: false, action: 'write', path, ...check }
    const body = Buffer.from(asString(content), 'utf8')
    const bytes = bom === true ? Buffer.concat([BOM_UTF8, body]) : body
    try {
        atomicWrite(path, bytes, { createParents })
    }
    catch (error) {
        return { ok: false, action: 'write', path, message: `Failed to write: ${error instanceof Error ? error.message : String(error)}` }
    }
    return { ok: true, action: 'write', path, bytes: bytes.length, revision: sha256(bytes), lines: countLines(asString(content)) }
}

function countLines(text) {
    if (text === '') return 0
    return text.split(/\r?\n/).length - (/\n$/.test(text) ? 1 : 0)
}

/**
 * edit：对原文做若干处 `oldText → newText` 替换。
 * 每条必须**唯一命中**，且各命中区间不得重叠 —— 不满足就整单失败（不猜、不部分应用）。
 */
/** 统计三种换行，取出现最多的作为写回风格（平局优先 CRLF）。 */
function dominantEol(text) {
    const crlf = (text.match(/\r\n/g) ?? []).length
    const cr = (text.match(/\r(?!\n)/g) ?? []).length
    const lf = (text.match(/(?<!\r)\n/g) ?? []).length
    if (crlf === 0 && cr === 0) return '\n'
    if (crlf >= cr && crlf >= lf) return '\r\n'
    if (cr > lf) return '\r'
    return '\n'
}

/** 把 CRLF / 孤立 CR 统一成 LF，并记录归一化下标 → 原文下标。 */
function normalizeNewlines(text) {
    let out = ''
    const map = []
    for (let index = 0; index < text.length; index += 1) {
        const ch = text[index]
        if (ch === '\r') {
            map.push(index)
            if (text[index + 1] === '\n') index += 1
            out += '\n'
        }
        else {
            map.push(index)
            out += ch
        }
    }
    map.push(text.length)
    return { text: out, map }
}

export function editFileOp({ path, edits, expectedRevision }) {
    if (!Array.isArray(edits) || edits.length === 0) return { ok: false, action: 'edit', path, message: 'edits must not be empty (each item is {oldText,newText})' }
    const check = checkRevision(path, expectedRevision)
    if (check.ok !== true) return { ok: false, action: 'edit', path, ...check }

    let bytes
    try {
        bytes = readFileSync(path)
    }
    catch (error) {
        return { ok: false, action: 'edit', path, message: `Failed to read: ${error instanceof Error ? error.message : String(error)}` }
    }
    const bom = sniffBom(bytes)
    const decoded = decodeBuffer(bytes, 'auto')
    const legacy = legacyEncodingOf(decoded)
    if (legacy !== null) {
        return { ok: false, action: 'edit', path, message: `The source file decoded as ${legacy}${decoded.ambiguous === true ? ' (that guess may be wrong; try reading it with an explicit encoding if the content looks off)' : ''}, and writing it back in the same encoding needs a transcoder; convert the file to UTF-8 first, then edit (so the encoding never changes silently)` }
    }
    const text = decoded.text
    // read 展示的是"归一化后的行"，模型复述的 oldText 通常用 \n；文件可能是 CRLF/CR。
    // 匹配前把两边都归一到 LF，命中后按映射回原文件偏移，newText 再按文件主 EOL 写回。
    const eol = dominantEol(text)
    const normalized = normalizeNewlines(text)
    const matches = []
    for (const edit of edits) {
        const rawOld = asString(edit?.oldText)
        const rawNew = asString(edit?.newText)
        if (rawOld === '') return { ok: false, action: 'edit', path, message: 'edits[].oldText must not be empty' }
        const oldText = normalizeNewlines(rawOld).text
        const newText = eol === '\n' ? normalizeNewlines(rawNew).text : normalizeNewlines(rawNew).text.split('\n').join(eol)
        const first = normalized.text.indexOf(oldText)
        if (first < 0) return { ok: false, action: 'edit', path, message: `oldText not found in the file: ${JSON.stringify(rawOld.slice(0, 80))}` }
        if (normalized.text.indexOf(oldText, first + 1) >= 0) {
            return { ok: false, action: 'edit', path, message: `oldText matches in multiple places (must be unique): ${JSON.stringify(rawOld.slice(0, 80))}; include more context and retry` }
        }
        matches.push({ start: normalized.map[first], end: normalized.map[first + oldText.length], newText })
    }
    matches.sort((a, b) => a.start - b.start)
    for (let i = 1; i < matches.length; i += 1) {
        if (matches[i].start < matches[i - 1].end) {
            return { ok: false, action: 'edit', path, message: 'Edit hunks overlap (the same text would be changed twice); split into two calls' }
        }
    }
    let output = ''
    let cursor = 0
    for (const match of matches) {
        output += text.slice(cursor, match.start) + match.newText
        cursor = match.end
    }
    output += text.slice(cursor)

    const encoded = encodeLike(output, decoded.encoding, bom)
    try {
        atomicWrite(path, encoded)
    }
    catch (error) {
        return { ok: false, action: 'edit', path, message: `Failed to write: ${error instanceof Error ? error.message : String(error)}` }
    }
    return { ok: true, action: 'edit', path, bytes: encoded.length, revision: sha256(encoded), replacements: matches.length, encoding: decoded.encoding }
}

/** 按原编码 + 原 BOM 写回（只支持 UTF-8 / UTF-16 系）。 */
function encodeLike(text, encoding, bom) {
    if (encoding === 'utf16le') {
        const body = Buffer.from(text, 'utf16le')
        return bom?.encoding === 'utf16le' ? Buffer.concat([BOM_UTF16LE, body]) : body
    }
    if (encoding === 'utf16be') {
        const body = Buffer.from(text, 'utf16le').swap16()
        return bom?.encoding === 'utf16be' ? Buffer.concat([Buffer.from([0xfe, 0xff]), body]) : body
    }
    const body = Buffer.from(text, 'utf8')
    return bom?.encoding === 'utf8' ? Buffer.concat([BOM_UTF8, body]) : body
}

export function copyFileOp({ path, to, overwrite = false, createParents = true }) {
    if (to === null) return { ok: false, action: 'copy', path, message: 'copy needs to (the destination path)', effectState: 'none' }
    if (existsSync(to) && overwrite !== true) return { ok: false, action: 'copy', path, message: `Target already exists: ${to} (pass overwrite:true to replace it)`, effectState: 'none' }
    try {
        if (createParents !== false) mkdirSync(dirname(to), { recursive: true })
        copyFileSync(path, to, overwrite === true ? 0 : 1)
    }
    catch (error) {
        // 复制可能已经写了一部分目标文件 ⇒ 副作用"不确定"，要求调用方核对，而不是盲目重试。
        return { ok: false, action: 'copy', path, message: `Failed to copy: ${error instanceof Error ? error.message : String(error)}`, effectState: 'unknown' }
    }
    return { ok: true, action: 'copy', path, to, bytes: statSync(to).size }
}

export function moveFileOp({ path, to, overwrite = false, createParents = true }) {
    if (to === null) return { ok: false, action: 'move', path, message: 'move needs to (the destination path)' }
    if (existsSync(to) && overwrite !== true) return { ok: false, action: 'move', path, message: `Target already exists: ${to} (pass overwrite:true to replace it)` }
    if (createParents !== false) mkdirSync(dirname(to), { recursive: true })
    try {
        renameSync(path, to)
        return { ok: true, action: 'move', path, to, mode: 'rename' }
    }
    catch (error) {
        // 跨卷 rename 会失败（EXDEV/EPERM）⇒ 退化成 复制 + 删源，并明确回显。
        try {
            copyFileSync(path, to, overwrite === true ? 0 : 1)
        }
        catch (second) {
            return { ok: false, action: 'move', path, message: `Failed to move (copy stage): ${second instanceof Error ? second.message : String(second)}`, effectState: 'unknown' }
        }
        try {
            unlinkSync(path)
        }
        catch (third) {
            // 目标已经写好、源还在 ⇒ 这是"部分生效"，重试前必须先核对。
            return { ok: false, action: 'move', path, to, message: `Copied to the destination, but removing the source failed: ${third instanceof Error ? third.message : String(third)} (effectState=applied: the destination exists, the source was not removed)`, effectState: 'applied' }
        }
        return { ok: true, action: 'move', path, to, mode: 'copy+unlink', note: `rename failed (${error instanceof Error ? error.message : String(error)}); fell back to copy + delete source` }
    }
}

/** 拒绝明显危险的目标（盘根/家目录），其余由调用方负责。 */
function unsafeTarget(path) {
    const normalized = resolve(path)
    return /^[A-Za-z]:[\\/]?$/.test(normalized) || normalized === '/' || normalized === join(process.env.USERPROFILE ?? '\u0000')
}

export function removeFileOp({ path, recursive = false, confirm = false }) {
    let stats
    try {
        stats = statSync(path)
    }
    catch (error) {
        return { ok: false, action: 'remove', path, message: `Does not exist or is unreadable: ${error instanceof Error ? error.message : String(error)}` }
    }
    if (unsafeTarget(path)) return { ok: false, action: 'remove', path, message: 'Refusing to remove a drive root or the home directory' }
    if (stats.isDirectory() && recursive !== true) {
        return { ok: false, action: 'remove', path, message: 'Is a directory; pass recursive:true to remove a directory' }
    }
    if (confirm !== true) {
        return { ok: true, action: 'remove', path, dryRun: true, wouldRemove: stats.isDirectory() ? 'directory (recursive)' : `${stats.size} B`, message: 'Preview (not deleted): pass confirm:true to delete' }
    }
    try {
        rmSync(path, { recursive: recursive === true, force: false })
    }
    catch (error) {
        // 递归删一半失败 ⇒ 可能已经删掉一部分，副作用不确定。
        return { ok: false, action: 'remove', path, message: `Failed to remove: ${error instanceof Error ? error.message : String(error)}`, effectState: 'unknown' }
    }
    return { ok: true, action: 'remove', path, removed: stats.isDirectory() ? 'directory (recursive)' : `${stats.size} B` }
}

export function mkdirOp({ path, recursive = true }) {
    try {
        mkdirSync(path, { recursive: recursive !== false })
    }
    catch (error) {
        return { ok: false, action: 'mkdir', path, message: `Failed to create directory: ${error instanceof Error ? error.message : String(error)}` }
    }
    return { ok: true, action: 'mkdir', path }
}

export function statOp({ path }) {
    try {
        const stats = statSync(path)
        return {
            ok: true,
            action: 'stat',
            path,
            size: stats.size,
            mtime: stats.mtime.toISOString(),
            isFile: stats.isFile(),
            isDirectory: stats.isDirectory(),
            revision: stats.isFile() ? currentRevision(path) : null,
        }
    }
    catch (error) {
        return { ok: false, action: 'stat', path, message: `Does not exist or is unreadable: ${error instanceof Error ? error.message : String(error)}` }
    }
}

/**
 * 单文件的**字面**批量替换（语义照 ops_replace，但不绑定之前的读取：每次重新读、重新算）。
 *  - `dryRun` 默认 true：只报"会改几处、在哪几行"，不落盘；
 *  - 二进制跳过；GB18030 文件若真的命中则拒绝（无法按原编码写回，先转 UTF-8）；
 *  - 回执带写后 revision，便于下一步操作。
 */
export function replaceInFileOp({ path, pattern, replacement = '', dryRun = true, maxMatches = 20000 }) {
    if (typeof pattern !== 'string' || pattern === '') return { ok: false, action: 'replace', path, message: 'pattern must not be empty (literal text, not a regex)' }
    let bytes
    try {
        bytes = readFileSync(path)
    }
    catch (error) {
        return { ok: false, action: 'replace', path, message: `Failed to read: ${error instanceof Error ? error.message : String(error)}` }
    }
    const bom = sniffBom(bytes)
    // UTF-16 的 ASCII 天然带 NUL：先看 BOM 再判二进制（否则 UTF-16 文本会被误当二进制跳过）。
    if (bom === null && bytes.subarray(0, 8192).includes(0)) return { ok: true, action: 'replace', path, matches: 0, skipped: true, message: 'Binary file, skipped' }
    const decoded = decodeBuffer(bytes, 'auto')
    const legacy = legacyEncodingOf(decoded)
    if (legacy !== null) {
        if (decoded.text.includes(pattern)) return { ok: false, action: 'replace', path, message: `${legacy} file matched, but it cannot be written back in its original encoding; convert it to UTF-8 first` }
        return { ok: true, action: 'replace', path, matches: 0, skipped: true, message: `${legacy} file (no match)` }
    }

    const positions = []
    let from = 0
    let matches = 0
    while (matches < maxMatches) {
        const at = decoded.text.indexOf(pattern, from)
        if (at < 0) break
        matches += 1
        // 行号按编辑器语义数：CRLF / CR / LF 都算换行（CR-only 文件不能全算第 1 行）。
        if (positions.length < 10) positions.push((decoded.text.slice(0, at).match(/\r\n|\r|\n/g) ?? []).length + 1)
        from = at + pattern.length
    }
    if (matches === 0) {
        // 多行 pattern 在 CRLF 文件里几乎必然匹配不到（read 展示的是归一化后的行）⇒ 明确指向 edit。
        if (/[\r\n]/.test(pattern)) {
            const kind = dominantEol(decoded.text) === '\r\n' ? 'CRLF' : (dominantEol(decoded.text) === '\r' ? 'CR' : 'LF')
            return { ok: true, action: 'replace', path, matches: 0, message: `No match: the pattern contains a newline, but the file uses ${kind} line endings; use edit for multi-line changes (it matches regardless of line endings)` }
        }
        return { ok: true, action: 'replace', path, matches: 0 }
    }
    const truncated = matches >= maxMatches

    if (dryRun !== false) {
        return { ok: true, action: 'replace', path, matches, dryRun: true, lines: positions, truncated }
    }
    const next = decoded.text.split(pattern).join(replacement)
    const encoded = encodeLike(next, decoded.encoding, bom)
    try {
        atomicWrite(path, encoded)
    }
    catch (error) {
        return { ok: false, action: 'replace', path, message: `Failed to write: ${error instanceof Error ? error.message : String(error)}` }
    }
    return { ok: true, action: 'replace', path, matches, bytes: encoded.length, revision: sha256(encoded), lines: positions, truncated }
}

/** 把写操作的结果渲染成一行式文本（模型据此决定下一步）。 */export function renderOpResult(result) {
    const parts = [`action=${result.action}`, `ok=${result.ok === true}`, `path=${result.path}`]
    if (result.to) parts.push(`to=${result.to}`)
    if (result.dryRun === true) parts.push('dryRun=true')
    if (result.bytes !== undefined) parts.push(`${result.bytes} B`)
    if (result.lines !== undefined) parts.push(`${result.lines} lines`)
    if (result.replacements !== undefined) parts.push(`${result.replacements} replacements`)
    if (result.revision) parts.push(`revision=${result.revision}`)
    if (result.mode) parts.push(`mode=${result.mode}`)
    if (result.wouldRemove) parts.push(`wouldRemove=${result.wouldRemove}`)
    if (result.removed) parts.push(`removed=${result.removed}`)
    if (result.ok !== true) parts.push(`effectState=${result.effectState ?? 'none'}`)
    const head = parts.join('  ')
    if (result.ok === true) return result.message ? `${head}\n${result.message}` : (result.note ? `${head}\n${result.note}` : head)
    return `${head}\n!! ${result.message ?? 'failed'}`
}

export { asPath, isAbsolute, resolve }
