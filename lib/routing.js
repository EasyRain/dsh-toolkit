/**
 * Compact routing section generated from the live tool registry (inspired by T-Auto/dsh-ops).
 *
 * Generated rather than hand-written because hand-written text drifts after tool merges/renames,
 * workspace-level AGENTS.md files do not cover every workspace, and only actually mounted tools
 * should be advertised. This section is paid for in every request, so it stays short and points
 * to the on-demand skills for details.
 */
const LINES = [
    {
        tools: ['table_diff', 'table_peek'],
        text: 'Tables, glossaries, configs, or exported data → `table_diff` (run `table_peek` first to see how the file was parsed); compare columns with `valueFieldA/B`; for translation checks add `normalize`',
    },
    {
        tools: ['ast_edit'],
        text: 'Renames / global text replacements → `ast_edit {mode:"literal"}` (AST patterns miss qualified uses such as `X.foo()` or `X::m`; the preview reports "N matches / M occurrences in the full text", and leftover text is rejected by default)',
    },
    {
        tools: ['session_read', 'session_diff', 'session_export', 'checkpoint'],
        text: 'Past sessions → `session_read` (pass `pattern` to filter) / `session_diff`; snapshots and rollback → `checkpoint {action:…}`',
    },
    {
        tools: ['download'],
        text: 'Downloads → `download {action:"probe"|"start"|"status"|"cancel"}` (probe before choosing threads)',
    },
]

/**
 * @param {string[]} published currently mounted tool names
 * @param {{skills?: string[]}} [options] registered skills that should be advertised
 * @returns {string} Markdown section; `''` when nothing relevant is mounted (no empty heading)
 */
export function renderRouting(published, options = {}) {
    const names = new Set(Array.isArray(published) ? published : [])
    const rows = LINES.filter((row) => row.tools.some((t) => names.has(t))).map((row) => `- ${row.text}`)
    const extra = []
    if (names.has('toolkit_check')) extra.push('- Plugin status and which families are enabled → `toolkit_check`')
    const skills = Array.isArray(options?.skills) ? options.skills.filter((name) => typeof name === 'string' && name !== '') : []
    if (skills.length > 0) extra.push(`- Usage notes and pitfalls → load the ${skills.map((name) => `\`${name}\``).join(' / ')} skill${skills.length > 1 ? 's' : ''} with the host \`skill\` tool`)
    const lines = [...rows, ...extra]
    if (lines.length === 0) return ''
    return ['## dsh-toolkit', ...lines].join('\n')
}

/**
 * **服务晚一步才就绪时的可重试注册**。
 *
 * 为什么需要（实测）：`ctx.inject(['systemPrompt'], cb)` 的回调在启动早期就会跑，
 * 那时服务对象**在**、但 `section()` 还没挂上 —— 同一台机器上有的 boot 记 `routing section registered`、
 * 有的 boot 记 `systemPrompt.section unavailable; routing section skipped`。一次性判断的后果是
 * **整个会话都少掉路由段**，而那段正是"这工具能用在哪"的显式说明（可发现性，不是装饰）。
 *
 * 语义：立刻试一次 → 失败按 `delays` 重试 → 成功即停；全失败才 `onGiveUp(次数)` 报一次。
 * `attempt` 抛异常按失败处理（服务形状没就绪就是"还不该成功"，不该炸掉整个 apply）。
 * 定时器默认 `unref()`：不阻止进程退出（无头运行里没等到也不算错）。
 *
 * @param {(attempt:number)=>boolean} attempt 返回 `true` = 成功，不再重试
 * @param {object} [options]
 * @param {number[]} [options.delays] 重试延时（ms），长度即重试次数；空 = 只试一次
 * @param {(ms:number, run:()=>void)=>void} [options.schedule] 注入调度器（自测用，免真等待）
 * @param {(attempts:number)=>void} [options.onGiveUp]
 * @returns {{attempts:()=>number, settled:()=>boolean}} 便于观测/断言
 */
export function retryRegister(attempt, { delays = [], schedule, onGiveUp } = {}) {
    let attempts = 0
    let settled = false
    const tick = () => {
        if (settled) return
        attempts += 1
        let ok = false
        try { ok = attempt(attempts) === true }
        catch { ok = false }
        if (ok) { settled = true; return }
        if (attempts > delays.length) {
            settled = true
            try { onGiveUp?.(attempts) } catch { /* 报告失败不影响其它段 */ }
            return
        }
        const wait = delays[attempts - 1]
        if (typeof schedule === 'function') { schedule(wait, tick); return }
        const timer = setTimeout(tick, wait)
        if (typeof timer?.unref === 'function') timer.unref()
    }
    tick()
    return { attempts: () => attempts, settled: () => settled }
}
