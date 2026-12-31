/**
 * dsh-toolkit —— 浏览器半（**手写**，不引构建链；）。
 *
 * 形态就是 dsh 客户端模块系统要的 lazy-CJS 工厂（对照本机已安装的 dsh-context /
 * dsh-better-sidebar 产物头尾确认过）：
 *     window.__ModuleLoader__.load({ id: '<包名>', factory: (require) => exports })
 * `id` 必须是**包名**（宿主把浏览器半挂在"specifier = 裸包名"的那一行上）。
 *
 * 这一半干什么：在 **设置（Settings）** 里加一节"工具集"，把六个家族开关做成真正的开关。
 * 依据（都来自 dsh 源码 / 本机已装插件的源码，不是猜的）：
 *   - 设置节注册到槽位 **`settings.section`**（`name/id/order/label`；0.2.0-rc.2 只投影
 *     id/order/label，图标由 shell 自己挑）—— 实证：dsh-better-sidebar 的
 *     `src/client/index.tsx:433`（MIT，本机安装版自带 src/）。
 *   - 值走客户端服务 **`ctx.configForms`**（`get(ns)` → `{ getSnapshot, subscribe, set, unset,
 *     mutate }`）；`whileServed([ns], register)` 只在宿主确实在服务这个命名空间时登记 ——
 *     实证：`@deepseek-ai/dsh-client-ui-settings` 的 `config-form-types.ts`（类型即契约）。
 *   - 命名空间 = **profile 条目 id**，只有 `.volatile()` 字段会被投影（宿主侧对应
 *     `lib/config-schema.js`）。改值经 ConfigEditor 落进 profile 的 patch 文件，宿主随后向该
 *     fiber 发 `loader/volatile-update`。
 *
 * 只用平台自带模块 `react`（PLATFORM_MODULES 里就有），其余全靠 ctx 服务 ⇒ 不需要打包器。
 */

window.__ModuleLoader__.load({
    id: 'dsh-toolkit',
    factory: (require) => {
        const React = require('react')
        const h = React.createElement

        /** 表单命名空间 = 我们的 profile 条目 id */
        const NS = 'dsh-toolkit'

        const DICT_ZH = {
            nav: '工具集',
            title: '工具集（dsh-toolkit）',
            desc: '**默认全部关闭**：不用的族不注册它的工具（省下常驻 schema）。按需打开，改完立即生效。',
            loading: '正在读取配置…',
            unavailable: '宿主没有把这个插件的配置暴露给本页面（配置不可写）。',
            readOnly: '当前配置层不可写（可能被上层 patch 覆盖）。',
            on: '开',
            off: '关',
            failed: '写入被拒绝，已回读宿主的真实值。',
            ast: 'AST 结构检索与改名',
            astHint: 'ast_search / ast_dump_tree / ast_test_rule / ast_edit（4 个）',
            table: '表对比',
            tableHint: 'table_diff / table_peek —— 任意表格式，哈希连接 O(N+M)',
            session: '会话日志',
            sessionHint: 'session_list / session_read / session_diff / session_export（4 个）',
            checkpoint: '快照与回滚',
            checkpointHint: 'checkpoint（7 个动作）+ /checkpoint、/rewind 命令',
            download: '下载器',
            downloadHint: 'download（start / probe / status / cancel）多线程 + 断点续传',
            file: '文件读写',
            fileHint: 'file（read/stat/write/edit/copy/move/remove/mkdir；编码探测 + revision CAS）',
            status: '状态检查',
            statusHint: 'toolkit_check（插件/工具注册状态；只在排查问题时打开）；也可随时运行 /toolkit-check 命令',
        }

        const DICT_EN = {
            nav: 'Toolkit',
            title: 'Toolkit (dsh-toolkit)',
            desc: 'Every family starts OFF: a disabled family registers no tools (less resident schema). Turn on what you need; changes apply immediately.',
            loading: 'Loading configuration…',
            unavailable: 'The Host does not expose this plugin’s configuration to this page.',
            readOnly: 'This configuration layer is read-only (probably overridden by a patch above).',
            on: 'On',
            off: 'Off',
            failed: 'The write was refused; the Host value was re-read.',
            ast: 'AST search & rename',
            astHint: 'ast_search / ast_dump_tree / ast_test_rule / ast_edit (4)',
            table: 'Table diff',
            tableHint: 'table_diff / table_peek — any table format, hash join O(N+M)',
            session: 'Session logs',
            sessionHint: 'session_list / session_read / session_diff / session_export (4)',
            checkpoint: 'Checkpoint & rewind',
            checkpointHint: 'checkpoint (7 actions) + /checkpoint, /rewind',
            download: 'Downloader',
            downloadHint: 'download (start / probe / status / cancel), multi-thread + resume',
            file: 'File access',
            fileHint: 'file (read/stat/write/edit/copy/move/remove/mkdir; encoding probe + revision CAS)',
            status: 'Status check',
            statusHint: 'toolkit_check (plugin/tool registration status; turn on only when troubleshooting); or run the /toolkit-check command',
        }

        /** 顺序即表单里的顺序；键名必须与 lib/config-schema.js 的 FAMILY_TOGGLES 一致。 */
        // `status` controls only the model tool `toolkit_check`; the `/toolkit-check` command is always available.
        const FIELDS = ['ast', 'table', 'session', 'checkpoint', 'download', 'file', 'status']

        const S = {
            head: { fontWeight: 600, fontSize: 13, marginBottom: 2 },
            sub: { fontSize: 12, opacity: 0.72, marginBottom: 12, lineHeight: 1.6 },
            row: { display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 0', borderTop: '1px solid color-mix(in srgb, currentColor 12%, transparent)' },
            text: { flex: '1 1 auto', minWidth: 0 },
            name: { fontSize: 13, lineHeight: 1.5 },
            hint: { fontSize: 12, opacity: 0.66, lineHeight: 1.55, marginTop: 2 },
            box: { font: 'inherit' },
            state: { fontSize: 12, opacity: 0.72, padding: '8px 0' },
        }

        /** 订阅快照：`subscribe` 返回 disposer，快照引用稳定到下次变化。 */
        function useSnapshot(form) {
            const [snap, setSnap] = React.useState(() => {
                try { return form.getSnapshot() } catch (error) { return { status: 'unavailable', error } }
            })
            React.useEffect(() => {
                let disposed = false
                const sync = () => { if (!disposed) { try { setSnap(form.getSnapshot()) } catch { /* 保持上一份快照 */ } } }
                sync()
                let off = () => {}
                try { off = form.subscribe(sync) } catch { /* 订阅不上就只显示首帧 */ }
                return () => { disposed = true; try { off() } catch { /* 释放失败无妨 */ } }
            }, [form])
            return snap
        }

        function Switch(props) {
            const { checked, disabled, onToggle, label } = props
            return h('input', {
                type: 'checkbox',
                checked,
                disabled,
                'aria-label': label,
                style: { width: 34, height: 18, margin: '2px 0 0', flex: '0 0 auto', accentColor: 'var(--dsw-alias-brand, currentColor)', cursor: disabled ? 'default' : 'pointer' },
                onChange: (event) => { onToggle(event.currentTarget.checked) },
            })
        }

        function makeSection(form, t) {
            return function ToolkitSettingsSection() {
                const snap = useSnapshot(form)
                const [notice, setNotice] = React.useState('')
                const status = snap?.status ?? 'loading'
                const value = (snap && typeof snap.value === 'object' && snap.value !== null) ? snap.value : {}
                const writable = status === 'ready' && snap?.writable !== false

                const onToggle = (key, next) => {
                    setNotice('')
                    let settled
                    try { settled = form.set(key, next) } catch (error) { settled = Promise.reject(error) }
                    Promise.resolve(settled).then((ok) => { if (ok === false) setNotice(t('failed')) }, () => { setNotice(t('failed')) })
                }

                const rows = FIELDS.map((key) => {
                    // 未写过的字段读到的是 schema 默认值 false；只有显式 true 才算开（与宿主侧同口径）。
                    const checked = value[key] === true
                    return h('div', { key, style: S.row }, [
                        h(Switch, { key: 'sw', checked, disabled: writable !== true, label: t(key), onToggle: (next) => { onToggle(key, next) } }),
                        h('div', { key: 'tx', style: S.text }, [
                            h('div', { key: 'n', style: S.name }, t(key)),
                            h('div', { key: 'h', style: S.hint }, t(key + 'Hint')),
                        ]),
                    ])
                })

                const state = status === 'ready'
                    ? (writable ? (notice ? h('div', { style: S.state }, notice) : null) : h('div', { style: S.state }, t('readOnly')))
                    : h('div', { style: S.state }, status === 'unavailable' ? t('unavailable') : t('loading'))

                return h('div', { style: S.box }, [
                    h('div', { key: 't', style: S.head }, t('title')),
                    h('div', { key: 'd', style: S.sub }, t('desc')),
                    state,
                    status === 'ready' ? h('div', { key: 'rows' }, rows) : null,
                ])
            }
        }

        /**
         * 只做三件事：绑字典 → 拿 configForms 的命名空间视图 → 在宿主服务该命名空间时登记设置节。
         * 全程"可选缝"：任一服务缺席都只是**这一节不出现**，不影响插件其它部分。
         */
        function apply(ctx) {
            let locale = null
            try {
                ctx.inject(['locale'], (c) => {
                    locale = c.locale
                    try { locale.register(NS, { zh: DICT_ZH, en: DICT_EN }) } catch { /* 字典注册失败就用内置中文 */ }
                })
            }
            catch { /* 没有 locale 服务：用内置中文 */ }

            const t = (key) => {
                try {
                    const text = locale && typeof locale.lookup === 'function' ? locale.lookup(NS, key) : undefined
                    if (typeof text === 'string' && text !== '') return text
                }
                catch { /* 查字典失败：回退 */ }
                return DICT_ZH[key] ?? key
            }

            try {
                ctx.inject(['configForms'], (c) => {
                    const forms = c.configForms
                    if (forms === null || typeof forms !== 'object' || typeof forms.get !== 'function') return
                    const form = forms.get(NS)
                    if (form === null || typeof form !== 'object' || typeof form.getSnapshot !== 'function') return
                    const Section = makeSection(form, t)
                    const register = () => c.slots.inject('settings.section', () => c.slots.register({
                        name: 'settings.section',
                        id: NS,
                        order: 60,
                        label: () => t('nav'),
                    }, Section))
                    // whileServed 的第二个参数是"登记函数"，返回它的 disposer（与官方 ui-settings-shell 同形）。
                    c.effect(() => forms.whileServed([NS], register), 'dsh-toolkit: settings section')
                })
            }
            catch { /* configForms 缺席：设置节不出现，插件其余部分照常 */ }
        }

        return {
            name: 'dsh-toolkit',
            inject: ['slots'],
            apply,
            // 测试缝（只给 client-half 自测用；宿主不会读它）
            __internals: {},
        }
    },
})
