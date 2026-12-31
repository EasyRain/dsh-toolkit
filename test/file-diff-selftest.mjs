/**
 * file diff 自测：单 hunk 修剪、分页、BOM/CRLF/尾换行差异、只读。
 * 跑法：node test/file-diff-selftest.mjs
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { tools } = await import('../lib/file/index.js')
const { diffFileOp } = await import('../lib/file/diff.js')

let failures = 0
const ok = (label, cond, extra = '') => {
    if (!cond) failures += 1
    console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${cond || extra === '' ? '' : `   <- ${String(extra).slice(0, 240)}`}`)
}

const dir = mkdtempSync(join(tmpdir(), 'tk-file-diff-'))
try {
    const def = tools((tool) => tool, { resolveWorkspaceCwd: () => dir })[0]
    const run = (args) => def.execute({ action: 'diff', ...args })

    console.log('== 1. 相同内容 ==')
    {
        const p = join(dir, 'same.txt')
        writeFileSync(p, 'a\nb\nc\n')
        const text = await run({ path: p, content: 'a\nb\nc\n' })
        ok('相同 ⇒ 明确说无改动', /Content is identical/.test(text) && !/@@/.test(text), text)
        ok('带 old/new 哈希与行数', /old=[0-9a-f]{12}/.test(text) && /new=[0-9a-f]{12}/.test(text), text)
    }

    console.log('== 2. 中间一行改动 ⇒ 单 hunk + 上下文 ==')
    {
        const p = join(dir, 'mid.txt')
        writeFileSync(p, 'a\nb\nc\nd\ne\nf\n')
        const text = await run({ path: p, content: 'a\nb\nC\nd\ne\nf\n' })
        ok('输出 @@ hunk 头', /@@ -\d+,\d+ \+\d+,\d+ @@/.test(text), text)
        ok('旧行以 - 开头、新行以 + 开头', /\n-c\n/.test(text) && /\n\+C\n/.test(text), text)
        ok('修剪后不重复上下文之外的行', !/^-a$/.test(text) && !/^-f$/.test(text), text)
    }

    console.log('== 3. 分页 ==')
    {
        const p = join(dir, 'page.txt')
        const oldLines = Array.from({ length: 30 }, (_, i) => `line ${i}`)
        writeFileSync(p, `${oldLines.join('\n')}\n`)
        const next = oldLines.map((line) => `${line} changed`).join('\n') + '\n'
        const first = await run({ path: p, content: next, limit: 5, offset: 0, context: 0 })
        ok('首页给 nextOffset', /nextOffset=5/.test(first), first)
        const second = await run({ path: p, content: next, limit: 5, offset: 5, context: 0 })
        ok('第二页内容不同且继续', /nextOffset=10/.test(second) && second !== first, second.slice(0, 120))
        const last = await run({ path: p, content: next, limit: 1000, offset: 0, context: 0 })
        ok('一页装完时不再给 nextOffset', !/nextOffset=/.test(last) && /hunk has \d+ lines/.test(last), last.slice(-80))
    }

    console.log('== 4. BOM / CRLF / 尾换行 ==')
    {
        const bom = join(dir, 'bom.txt')
        writeFileSync(bom, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('a\nb\n')]))
        const bomText = await run({ path: bom, content: 'a\nb\n' })
        ok('BOM 文件：行相同但提示 BOM', /BOM/.test(bomText) && !/@@/.test(bomText), bomText)

        const crlf = join(dir, 'crlf.txt')
        writeFileSync(crlf, 'a\r\nb\r\n')
        const crlfText = await run({ path: crlf, content: 'a\nb\n' })
        ok('CRLF 文件：指出换行符差异（文件 CRLF → 写入 LF）', /line endings differ/.test(crlfText) && /CRLF/.test(crlfText), crlfText)

        const tail = join(dir, 'tail.txt')
        writeFileSync(tail, 'a\nb\n')
        const tailText = await run({ path: tail, content: 'a\nb' })
        ok('尾换行差异被指出', /trailing newline/.test(tailText) && !/@@/.test(tailText), tailText)
        const crOnly = join(dir, 'cr-only.txt')
        writeFileSync(crOnly, 'a' + String.fromCharCode(13) + 'b' + String.fromCharCode(13))
        const crText = await run({ path: crOnly, content: 'a' + String.fromCharCode(10) + 'b' + String.fromCharCode(10) })
        ok('CR-only 与 LF 视为行内容相同（只差换行符）', /line endings differ/.test(crText) && !/@@/.test(crText), crText)
    }

    console.log('== 4b. 审计补的边界：二进制 / 超大 / offset 越界 / 编码 ==')
    {
        const png = join(dir, 'x.png')
        writeFileSync(png, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([0x00, 0x01, 0x02])]))
        const bin = await run({ path: png, content: 'x' })
        ok('二进制文件拒绝做行 diff（不给乱码 hunk）', /Binary file/.test(bin) && !/@@/.test(bin), bin)

        const gbk = join(dir, 'gbk.txt')
        writeFileSync(gbk, Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0a]))
        const gbkText = await run({ path: gbk, content: '中文' + String.fromCharCode(10) })
        ok('GB18030 文件提示会整体重编码', /encoding=gb18030/.test(gbkText) && /re-encodes the whole file/.test(gbkText), gbkText)

        const u16 = join(dir, 'u16.txt')
        writeFileSync(u16, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a' + String.fromCharCode(10), 'utf16le')]))
        const u16Text = await run({ path: u16, content: 'a' + String.fromCharCode(10) })
        ok('UTF-16 文件提示会整体重编码', /encoding=utf16le/.test(u16Text) && /re-encodes the whole file/.test(u16Text), u16Text)

        const t = join(dir, 'off.txt')
        writeFileSync(t, 'a' + String.fromCharCode(10) + 'b' + String.fromCharCode(10))
        const off = await run({ path: t, content: 'A' + String.fromCharCode(10) + 'B' + String.fromCharCode(10), offset: 999 })
        ok('offset 越界明确提示（不是静默空页）', /past the end of the/.test(off), off)

        const dirTarget = await run({ path: dir, content: 'x' })
        ok('目录明确拒绝', /Is a directory/.test(dirTarget), dirTarget)
        const noPath = diffFileOp({ content: 'x' })
        ok('缺 path 明确拒绝', noPath.ok === false && /needs path/.test(noPath.error), JSON.stringify(noPath))
    }

    console.log('== 5. 错误与只读 ==')
    {
        const missing = await run({ path: join(dir, 'nope.txt'), content: 'x' })
        ok('文件不存在 ⇒ 明确报错', /Cannot read file/.test(missing), missing)
        const noContent = await run({ path: join(dir, 'nope.txt') })
        ok('缺 content ⇒ 明确报错', /needs content/.test(noContent), noContent)
        const p = join(dir, 'readonly.txt')
        writeFileSync(p, 'x\n')
        const before = await run({ path: p, content: 'y\n' })
        ok('diff 不改文件（写完读回仍是 x）', /@@/.test(before) && (await import('node:fs')).readFileSync(p, 'utf8') === 'x\n')
        const direct = diffFileOp({ path: p, content: 'z\n', limit: 1 })
        ok('直接调用也返回分页字段', direct.ok === true && direct.total >= 1 && typeof direct.nextOffset === 'number', JSON.stringify(direct).slice(0, 120))
    }
}
finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* Windows 偶发占用 */ }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exitCode = failures === 0 ? 0 : 1
