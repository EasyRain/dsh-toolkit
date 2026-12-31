/**
 * file —— 一个工具，十个动作：read / stat / diff / write / edit / replace / copy / move / remove / mkdir。
 *
 * 为什么收敛成一个：与 checkpoint（7 动作）、download（4 动作）同一思路 —— 文件操作是同一件事的不同动词，
 * 拆成 8 个工具只会让常驻 schema 变贵、还让模型在多工具之间犹豫。语义参考 dsh-ops 的
 * `ops_read_files` / `ops_inspect_local_file` / `ops_write_file` / `ops_edit_file` / `stat|copy|move|remove`
 * （MIT，`Copyright (c) 2026 T-Auto and the dsh-ops contributors`；出处见包根 `THIRD-PARTY-NOTICES.md`），
 * 实现为纯 JS（ops 的核心在 Rust worker 里，不能直接复用）。
 *
 * 与宿主自带 `read` / `write` 的差异（也就是这个工具存在的理由）：
 *  - **编码**：BOM / 严格 UTF-8 / GB18030 回退，并回报依据（宿主 read 假定 UTF-8，GBK 文本全是乱码）；
 *  - **多文件 + 多区间**：一次读完一个模块的 6 个语言文件；
 *  - **二进制**给 hex 预览而不是乱码；
 *  - **CAS**：`expectedRevision`（sha256 或 `absent`）+ 原子写，避免"读到旧内容再覆盖"。
 */
import { isAbsolute, resolve as resolvePath } from 'node:path'
import { collectFiles } from '../glob.js'
import { assertWritableTargets } from '../guard.js'
import { LIMITS, readOne, renderReport } from './read.js'
import { copyFileOp, editFileOp, mkdirOp, moveFileOp, removeFileOp, renderOpResult, replaceInFileOp, statOp, writeFileOp } from './write.js'
import { diffFileOp } from './diff.js'

export const ACTIONS = ['read', 'stat', 'diff', 'write', 'edit', 'replace', 'copy', 'move', 'remove', 'mkdir']

const ENCODINGS = ['auto', 'utf8', 'utf16le', 'utf16be', 'gb18030', 'big5', 'shift_jis', 'euc-kr', 'euc-jp', 'windows-1251', 'iso-8859-1']

/** replace 一次最多扫多少个文件（超出会明确提示分批）。 */
const REPLACE_MAX_FILES = 1000

/** replace 的回执：默认预览时只报"会改几处、在哪几行"，`dryRun:false` 才带写后 revision。 */
function renderReplaceReport(results, { pattern, replacement, dryRun, limitReached, binarySkipped = 0 }) {
    const okResults = results.filter((result) => result.ok === true)
    const matches = okResults.reduce((sum, result) => sum + (result.matches ?? 0), 0)
    const changed = okResults.filter((result) => (result.matches ?? 0) > 0).length
    const head = `replace ${JSON.stringify(pattern)} → ${JSON.stringify(replacement)}  ${dryRun ? 'dryRun=true (preview only, nothing written)' : 'written'}  ${changed} files / ${matches} matches`
        + (binarySkipped > 0 ? ` (${binarySkipped} binary files skipped as well; use a byte-level tool to modify binaries)` : '')
    const lines = []
    // 0 命中的文件过去被直接跳过 ⇒「二进制跳过」「多行 pattern 请用 edit」「GB18030 未命中」这些提示
    // 永远到不了模型手里（实测：工具层只报“0 处”，模型会以为文件里真没有）。
    const notes = new Map()
    for (const result of results) {
        if (result.ok !== true) {
            lines.push(`!! ${result.path}: ${result.message ?? 'failed'}`)
            continue
        }
        if ((result.matches ?? 0) === 0) {
            if (typeof result.message === 'string' && result.message !== '') {
                const paths = notes.get(result.message) ?? []
                if (paths.length < 3) paths.push(result.path)
                notes.set(result.message, paths)
            }
            continue
        }
        const where = Array.isArray(result.lines) && result.lines.length > 0
            ? `(lines ${result.lines.join(', ')}${result.matches > result.lines.length ? '…' : ''})`
            : ''
        lines.push(`${result.path}: ${result.matches} matches${where}${result.revision ? `  revision=${result.revision}` : ''}${result.truncated ? '  [maxMatches reached; count incomplete]' : ''}`)
    }
    for (const [message, paths] of notes) lines.push(`(${message}: ${paths.join(', ')}${paths.length >= 3 ? ' and more' : ''})`)
    if (limitReached) lines.push(`(file count reached the limit of ${REPLACE_MAX_FILES}; truncated — split into batches or pass more specific paths)`)
    return [head, ...lines].join('\n')
}

export function tools(defineTool, options = {}) {
    const workspace = typeof options.resolveWorkspaceCwd === 'function' ? options.resolveWorkspaceCwd : () => null
    // 写操作的沙箱闸门：宿主策略管不到插件代码，只能自己问（见 lib/guard.js）。
    const getCtx = typeof options.getCtx === 'function' ? options.getCtx : () => null
    const baseDir = () => {
        try {
            const cwd = workspace()
            if (typeof cwd === 'string' && cwd !== '') return cwd
        }
        catch { /* 拿不到就用进程 cwd */ }
        return process.cwd()
    }
    const absolute = (file) => (isAbsolute(file) ? file : resolvePath(baseDir(), file))

    return [
        defineTool({
            name: 'file',
            description:
                'File operations in one tool, selected by `action`: read (default) reads text with encoding detection ' +
                '(BOM / strict UTF-8 / strict GB18030 fallback), multiple files and line ranges, with a hex preview for binary files; ' +
                'read also extracts text from .docx (paragraphs), .xlsx (sheets/rows/cells) and .pptx (slides) without full rendering, ' +
                'and refuses .pdf with a pointer to the office skill; ' +
                'every read returns the whole-file revision (sha256) plus complete/nextOffset for continuation and truncatedInLine for over-long lines; ' +
                'stat returns size/mtime/revision; diff previews one file against proposed content as a single prefix/suffix-trimmed hunk ' +
                '(paged by offset/limit, with old/new sha256 and line counts; it never writes); write creates or replaces a whole file (UTF-8, optional BOM) with an optional ' +
                'CAS expectedRevision (sha256, or "absent" to create only); edit applies unique, non-overlapping oldText→newText hunks ' +
                'and preserves the original encoding and BOM; replace rewrites literal text across path/paths (files, directories or globs), ' +
                'previewing by default (dryRun:false writes); copy and move take a destination `to`; remove previews by default and ' +
                'needs confirm:true to delete (directories need recursive:true); mkdir creates directories. ' +
                'All writes are atomic (temp file + rename) and every write/edit returns the new revision for the next CAS. ' +
                'Bounded: 1 MB per file by default and 2 MB total per call, at most 20 files / 20 ranges / 4000 lines.',
            parameters: {
                action: { type: 'string', enum: ACTIONS, required: true, description: 'What to do: read (default) / stat / diff / write / edit / replace / copy / move / remove / mkdir.' },
                path: { type: 'string', description: 'Target file or directory (relative paths resolve against the session workspace).' },
                paths: { type: 'array', items: { type: 'string' }, description: 'Several files to read at once (max 20); read only.' },
                ranges: { type: 'array', items: { type: 'string' }, description: 'Line ranges for read, applied to every file: ["1-40","120"], 1-based and inclusive.' },
                encoding: { type: 'string', enum: ENCODINGS, description: 'read: auto (default) tries BOM, then strict UTF-8, then all CJK candidates (gb18030 / big5 / shift_jis / euc-kr / euc-jp) and picks the most plausible one, flagging ambiguity; force one to be sure: utf8 / utf16le / utf16be / gb18030 / big5 / shift_jis / euc-kr / euc-jp / windows-1251 / iso-8859-1 (single-byte ones must be explicit).' },
                maxBytes: { type: 'integer', description: `read: bytes per file before truncating (default ${LIMITS.maxBytes}, max ${LIMITS.hardMaxBytes}).` },
                content: { type: 'string', description: 'write: the entire new file content (UTF-8); diff: the proposed complete content.' },
                bom: { type: 'boolean', description: 'write: prepend a UTF-8 BOM.' },
                offset: { type: 'integer', description: 'diff: 0-based first hunk line to return (default 0).' },
                limit: { type: 'integer', description: 'diff: hunk lines per page (default 100, max 1000).' },
                context: { type: 'integer', description: 'diff: context lines around the hunk (default 3, max 20).' },
                edits: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            oldText: { type: 'string', description: 'Exact text to find; must occur exactly once.' },
                            newText: { type: 'string', description: 'Replacement text (may be empty to delete).' },
                        },
                        required: ['oldText', 'newText'],
                    },
                    description: 'edit: list of {oldText,newText}; each must be unique and must not overlap.',
                },
                pattern: { type: 'string', description: 'replace: literal text to find (not a regex).' },
                replacement: { type: 'string', description: 'replace: replacement text; an empty string deletes the matches.' },
                dryRun: { type: 'boolean', description: 'replace: preview only (default true); pass false to actually write.' },
                expectedRevision: { type: 'string', description: 'write/edit: CAS token — the sha256 returned by a previous call, or "absent" to require a new file.' },
                to: { type: 'string', description: 'copy/move: destination path (same workspace base as path).' },
                overwrite: { type: 'boolean', description: 'copy/move: allow replacing an existing destination (default false).' },
                recursive: { type: 'boolean', description: 'remove: allow deleting a directory tree; mkdir: create parents (default true).' },
                confirm: { type: 'boolean', description: 'remove: actually delete; without it remove only reports what would be deleted.' },
                createParents: { type: 'boolean', description: 'write/copy/move: create missing parent directories (default true).' },
            },
            output: {
                schema: { type: 'string', description: 'read: per-file blocks with encoding/size/lines and numbered lines. Other actions: one line with action/ok/path/bytes/revision, plus a message on failure.' },
                render: (_args, value) => [{ type: 'text', text: String(value) }],
            },
            async execute(args, exec) {
                const action = typeof args?.action === 'string' && args.action !== '' ? args.action : 'read'
                if (!ACTIONS.includes(action)) throw new Error(`Unknown action: ${JSON.stringify(action)}; available: ${ACTIONS.join(', ')}`)
                const rawPath = typeof args?.path === 'string' && args.path.trim() !== '' ? args.path.trim() : null

                if (action === 'read') {
                    const many = Array.isArray(args?.paths) ? args.paths.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim()) : []
                    const files = many.length > 0 ? many : (rawPath === null ? [] : [rawPath])
                    if (files.length === 0) throw new Error('read needs path or paths')
                    if (files.length > LIMITS.maxFiles) throw new Error(`At most ${LIMITS.maxFiles} files can be read per call (got ${files.length}); split into batches`)
                    const ranges = Array.isArray(args?.ranges) && args.ranges.length > 0 ? args.ranges : null
                    if (ranges !== null && ranges.length > LIMITS.maxRanges) throw new Error(`ranges accepts at most ${LIMITS.maxRanges} ranges (got ${ranges.length})`)
                    // 多文件共享一份总预算：否则 20 个 1 MB 文件足以把上下文撑爆。
                    const requested = Math.min(Math.max(256, Number(args?.maxBytes) || LIMITS.maxBytes), LIMITS.hardMaxBytes)
                    let remaining = LIMITS.totalBytes
                    const results = files.map((file) => {
                        const target = absolute(file)
                        if (remaining <= 256) return { ok: false, path: target, error: `Output budget (${LIMITS.totalBytes} B) exhausted; read in batches or use a smaller maxBytes` }
                        const result = readOne(target, { ranges, encoding: args?.encoding, maxBytes: Math.min(requested, remaining) })
                        if (result.ok === true && result.stat) remaining -= Math.min(result.stat.size, requested)
                        return result
                    })
                    return renderReport(results, { maxBytes: requested })
                }

                if (rawPath === null && action !== 'replace') throw new Error(`${action} needs path`)
                const path = rawPath === null ? null : absolute(rawPath)
                const to = typeof args?.to === 'string' && args.to.trim() !== '' ? absolute(args.to.trim()) : null

                // 写类动作先过沙箱闸门（dryRun 的 replace / remove 预览不写盘，放行）。
                const WRITE_ACTIONS = new Set(['write', 'edit', 'copy', 'move', 'remove', 'mkdir'])
                // replace 默认 dryRun=true（预览）；remove 默认只报告、confirm:true 才真删。
                const previewOnly = (action === 'replace' && args?.dryRun !== false) || (action === 'remove' && args?.confirm !== true)
                if (WRITE_ACTIONS.has(action) && !previewOnly) {
                    // 只检查**会被修改的**那一侧：copy 只写目标（从工作区外复制进来是合法的读），
                    // move 会删源 ⇒ 源和目标都要检查；其余动作只看 path。
                    // 必须带上 session：`sandboxPolicy.resolve()` 不带 session 时给的是**默认**策略
                    // （workspaceRoot = profile 目录），会把工作区内的正常写入误判成越界。
                    const targets = action === 'copy' ? [to] : (action === 'move' ? [path, to] : [path])
                    assertWritableTargets(getCtx(), targets.filter((item) => typeof item === 'string' && item !== ''), { session: exec?.agent?.session })
                }

                // dryRun 只对 replace / remove 有意义；edit/write 等拿到 true 时静默写盘会违背直觉。
                // dryRun 只对 replace / remove 有意义（diff 本身就是只读预览，给了也无害）；
                // edit/write 拿到 true 时静默写盘会违背直觉，所以明确拒绝。
                if (args?.dryRun === true && action !== 'replace' && action !== 'remove' && action !== 'diff') {
                    throw new Error(`dryRun only applies to replace / remove; ${action} does not preview. Use action:"diff" to see the planned change, then run ${action}`)
                }
                switch (action) {
                    case 'stat':
                        return renderOpResult(statOp({ path }))
                    case 'diff': {
                        const result = diffFileOp({ path, content: args?.content, offset: args?.offset, limit: args?.limit, context: args?.context })
                        return result.ok === true ? result.text : `!! ${result.error}`
                    }
                    case 'write':
                        if (args?.content === undefined) throw new Error('write needs content (the whole file content)')
                        return renderOpResult(writeFileOp({ path, content: args.content, expectedRevision: args?.expectedRevision, bom: args?.bom === true, createParents: args?.createParents !== false }))
                    case 'edit':
                        return renderOpResult(editFileOp({ path, edits: args?.edits, expectedRevision: args?.expectedRevision }))
                    case 'replace': {
                        const pattern = typeof args?.pattern === 'string' ? args.pattern : ''
                        if (pattern === '') throw new Error('replace needs a non-empty pattern (literal text, not a regex)')
                        const replacement = typeof args?.replacement === 'string' ? args.replacement : ''
                        const targets = Array.isArray(args?.paths) && args.paths.length > 0 ? args.paths : (rawPath === null ? [] : [rawPath])
                        if (targets.length === 0) throw new Error('replace needs path or paths (file / directory / glob)')
                        const base = baseDir()
                        const absoluteTargets = targets.map((target) => (isAbsolute(target) ? target : resolvePath(base, target)))
                        const collected = await collectFiles(absoluteTargets, { cwd: base, maxFiles: REPLACE_MAX_FILES })
                        const dryRun = args?.dryRun !== false
                        // 真正会写盘时才按**收集到的具体文件**过闸门（path/paths 里可能是 glob）。
                        if (!dryRun) assertWritableTargets(getCtx(), collected.files, { session: exec?.agent?.session })
                        const results = collected.files.map((file) => replaceInFileOp({ path: file, pattern, replacement, dryRun }))
                        return renderReplaceReport(results, { pattern, replacement, dryRun, limitReached: collected.limitReached === true, binarySkipped: collected.binarySkipped ?? 0 })
                    }
                    case 'copy':
                        return renderOpResult(copyFileOp({ path, to, overwrite: args?.overwrite === true, createParents: args?.createParents !== false }))
                    case 'move':
                        return renderOpResult(moveFileOp({ path, to, overwrite: args?.overwrite === true, createParents: args?.createParents !== false }))
                    case 'remove':
                        return renderOpResult(removeFileOp({ path, recursive: args?.recursive === true, confirm: args?.confirm === true }))
                    case 'mkdir':
                        return renderOpResult(mkdirOp({ path, recursive: args?.recursive !== false }))
                    default:
                        throw new Error(`Unknown action: ${action}`)
                }
            },
        }),
    ]
}

export function apply(ctx, defineTool, options = {}) {
    const list = tools(defineTool, options)
    for (const tool of list) ctx.tools.register(tool)
    return list.length
}