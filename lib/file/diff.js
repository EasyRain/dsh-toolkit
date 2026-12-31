/**
 * file diff —— 「这个文件 vs 我准备写入的内容」的只读预览。
 *
 * 与 table_diff（两张表按键比对）、ast_edit 的 staged 预览不是一回事：
 * 这里回答的是"我若用 write 落盘，会改动哪几行"，用**公共前缀/后缀按行修剪**后
 * 只输出一个替换 hunk（不做最小 diff、不建 LCS 矩阵），大文件也是 O(行数)。
 * 分页按 hunk 行给 offset/limit，避免一次把整段 diff 灌进上下文。
 *
 * 三条硬边界（审计后补，都是"看起来能用、实际会误导"的坑）：
 *  ① 二进制文件不做行 diff（会出现整屏乱码 hunk）⇒ 直接拒绝并指向 read 的 hex；
 *  ② 旧文件有大小上限（整文件读入内存）⇒ 超过就要求分段；
 *  ③ **编码差异必须说清**：write 只会写 UTF-8，GB18030 / UTF-16 文件即使"行内容相同"，
 *     落盘也会整体重编码 —— 不能笼统说成"换行符或 BOM 差异"。
 */
import { readFileSync, statSync } from 'node:fs'
import { decodeBuffer, looksBinary, sniffBom } from './read.js'
import { sha256 } from './write.js'

const DEFAULT_LIMIT = 100
const MAX_LIMIT = 1000
const DEFAULT_CONTEXT = 3
const MAX_CONTEXT = 20
const MAX_PROPOSED_BYTES = 2 * 1024 * 1024
/** 旧文件整文件读入内存；超过这个体积就该用 read + 分段看，而不是 diff。 */
const MAX_OLD_BYTES = 8 * 1024 * 1024

const clampInt = (value, min, max, fallback) => {
    const n = Number(value)
    if (!Number.isFinite(n)) return fallback
    return Math.min(Math.max(min, Math.trunc(n)), max)
}

/** 统一按 LF 切行，并记住原文是否以换行结尾（尾行差异也算改动）。 */
function splitLines(text) {
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const trailingNewline = normalized.endsWith('\n')
    const lines = normalized.split('\n')
    if (trailingNewline) lines.pop()
    return { lines, trailingNewline }
}

/** 文本里占多数的换行风格（用于解释"字节不同但行相同"到底差在哪）。 */
function eolKind(text) {
    const crlf = (text.match(/\r\n/g) ?? []).length
    const cr = (text.match(/\r(?!\n)/g) ?? []).length
    const lf = (text.match(/(?<!\r)\n/g) ?? []).length
    if (crlf === 0 && cr === 0 && lf === 0) return 'none'
    if (crlf >= cr && crlf >= lf) return 'CRLF'
    if (cr > lf) return 'CR'
    return 'LF'
}

export function diffFileOp({ path, content, offset, limit, context } = {}) {
    if (typeof path !== 'string' || path.trim() === '') return { ok: false, error: 'diff needs path (the target file)' }
    if (typeof content !== 'string') return { ok: false, error: 'diff needs content (the complete text you intend to write)' }
    if (Buffer.byteLength(content, 'utf8') > MAX_PROPOSED_BYTES) {
        return { ok: false, error: `content is too large (>${MAX_PROPOSED_BYTES / 1048576} MB); diff is not meant for a one-shot preview this big` }
    }
    let stats
    try { stats = statSync(path) }
    catch (error) {
        return { ok: false, error: `Cannot read file: ${path} (${error instanceof Error ? error.message : String(error)})` }
    }
    if (stats.isDirectory()) return { ok: false, error: `Is a directory, not a file: ${path}` }
    if (!stats.isFile()) return { ok: false, error: `Not a regular file: ${path}` }
    if (stats.size > MAX_OLD_BYTES) {
        return { ok: false, error: `File too large (${(stats.size / 1048576).toFixed(1)} MB > ${MAX_OLD_BYTES / 1048576} MB); no whole-file diff; use file read to view it in sections, or narrow the change first` }
    }
    let buffer
    try { buffer = readFileSync(path) }
    catch (error) {
        return { ok: false, error: `Cannot read file: ${path} (${error instanceof Error ? error.message : String(error)})` }
    }
    const bom = sniffBom(buffer)
    // UTF-16 的 ASCII 字符天然带 NUL ⇒ BOM 优先，再判二进制（与 read 的顺序一致）。
    if (bom === null && looksBinary(buffer)) {
        return { ok: false, error: `Binary file: no line-level diff for ${path} (to inspect it use file read, which returns a hex preview)` }
    }
    const hasBom = bom !== null
    const decoded = decodeBuffer(buffer, 'auto')
    const oldText = decoded.text
    const encoding = decoded.encoding
    const nextBytes = Buffer.from(content, 'utf8')
    const oldHash = sha256(buffer)
    const newHash = sha256(nextBytes)
    const old = splitLines(oldText)
    const next = splitLines(content)

    let start = 0
    const paired = Math.min(old.lines.length, next.lines.length)
    while (start < paired && old.lines[start] === next.lines[start]) start += 1
    let oldEnd = old.lines.length
    let newEnd = next.lines.length
    while (oldEnd > start && newEnd > start && old.lines[oldEnd - 1] === next.lines[newEnd - 1]) {
        oldEnd -= 1
        newEnd -= 1
    }
    const sameLines = start === old.lines.length && oldEnd === start && newEnd === start
    const head = [
        `diff ${path}`,
        `old=${oldHash.slice(0, 12)}  ${old.lines.length} lines${old.trailingNewline ? '' : ' (no trailing newline)'}${hasBom ? `  BOM` : ''}${encoding === 'utf8' ? '' : `  encoding=${encoding}`}`,
        `new=${newHash.slice(0, 12)}  ${next.lines.length} lines${next.trailingNewline ? '' : ' (no trailing newline)'}`,
    ]
    // write 只写 UTF-8（BOM 由 bom:true 决定）⇒ 非 UTF-8 文件的"行相同"绝不等于"落盘无变化"。
    const reencode = encoding !== 'utf8'
    const encodeNote = reencode
        ? `the file encoding is ${encoding} and write always writes UTF-8 ⇒ writing re-encodes the whole file (same content lines, all bytes change)`
        : ''
    if (sameLines) {
        const notes = []
        if (reencode) notes.push(encodeNote)
        if (old.trailingNewline !== next.trailingNewline) {
            notes.push(next.trailingNewline ? 'Line content is identical, but the new content adds a trailing newline' : 'Line content is identical, but the new content drops the trailing newline')
        }
        if (oldHash !== newHash) {
            const oldEol = eolKind(oldText)
            const newEol = eolKind(content)
            if (oldEol !== newEol && oldEol !== 'none' && newEol !== 'none') {
                notes.push(`Line content is identical, but the line endings differ (file ${oldEol} → writing ${newEol})`)
            }
            else if (hasBom) {
                notes.push('Content is identical (the file has a BOM; write drops the BOM by default — pass bom:true to keep it)')
            }
            else if (notes.length === 0) {
                notes.push('Line content is identical, but the bytes differ (BOM or trailing-newline difference; write writes content as given)')
            }
        }
        if (notes.length === 0) notes.push('Content is identical; no changes')
        return { ok: true, text: [...head, notes.join('; ')].join('\n') }
    }
    const contextLines = clampInt(context, 0, MAX_CONTEXT, DEFAULT_CONTEXT)
    const from = Math.max(0, start - contextLines)
    const oldTo = Math.min(old.lines.length, oldEnd + contextLines)
    const newTo = Math.min(next.lines.length, newEnd + contextLines)
    const hunk = [`@@ -${from + 1},${oldTo - from} +${from + 1},${newTo - from} @@`]
    for (let index = from; index < start; index += 1) hunk.push(` ${old.lines[index]}`)
    for (let index = start; index < oldEnd; index += 1) hunk.push(`-${old.lines[index]}`)
    for (let index = start; index < newEnd; index += 1) hunk.push(`+${next.lines[index]}`)
    for (let index = oldEnd; index < oldTo; index += 1) hunk.push(` ${old.lines[index]}`)

    const pageSize = clampInt(limit, 1, MAX_LIMIT, DEFAULT_LIMIT)
    const pageStart = clampInt(offset, 0, hunk.length, 0)
    if (pageStart >= hunk.length) {
        return { ok: true, text: [...head, `(offset=${pageStart} is past the end of the ${hunk.length}-line hunk; hunk lines are 0-based)`].join('\n'), nextOffset: null, total: hunk.length }
    }
    const page = hunk.slice(pageStart, pageStart + pageSize)
    const nextOffset = pageStart + page.length
    const tail = reencode ? `\n(Note: ${encodeNote})` : ''
    const footer = nextOffset < hunk.length
        ? `(hunk lines ${pageStart + 1}-${nextOffset}/${hunk.length}; nextOffset=${nextOffset} continues)${tail}`
        : `(hunk has ${hunk.length} lines in total)${tail}`
    return { ok: true, text: [...head, ...page, footer].join('\n'), nextOffset: nextOffset < hunk.length ? nextOffset : null, total: hunk.length }
}
