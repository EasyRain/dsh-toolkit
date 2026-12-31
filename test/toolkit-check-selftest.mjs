// toolkit_check self-test: registration, status report, ledger, skills, routing, config, schema budget
import { readFileSync } from 'node:fs'
import { apply, buildReport, formatStatus, probeDependencies } from '../lib/check/index.js'
import * as status from '../lib/status.js'
import { skillDefinitions, splitGuide, registerSkills, registeredSkillNames } from '../lib/skills.js'

let failures = 0
const ok = (label, cond, extra = '') => { if (!cond) failures++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? `  ${extra}` : ''}`) }

console.log('== 1. registration and shape ==')
const captured = []
apply({ tools: { register: (tool) => captured.push(tool) } }, (def) => def)
const tool = captured[0]
ok('registers exactly one tool', captured.length === 1, captured.map((t) => t.name).join(','))
ok('name is toolkit_check', tool?.name === 'toolkit_check')
ok('description explains purpose and content', /status/i.test(tool.description) && /families/i.test(tool.description) && /registered/i.test(tool.description) && /errors/i.test(tool.description))
ok('has no parameters (empty field map, not raw JSON Schema)', tool.parameters && typeof tool.parameters === 'object' && Object.keys(tool.parameters).length === 0 && tool.parameters.type === undefined && tool.parameters.properties === undefined, JSON.stringify(Object.keys(tool.parameters ?? {})))
ok('schema stays small (resident cost)', JSON.stringify(tool).length < 1400, `${JSON.stringify(tool).length} chars`)
ok('output is a string schema with a renderer', tool.output?.schema?.type === 'string' && typeof tool.output.render === 'function' && tool.output.render([], 'x')[0].text === 'x')

console.log('== 1b. /toolkit-check command registration ==')
{
    const commands = []
    apply({
        tools: { register: () => {} },
        commands: { register: (def) => { commands.push(def); return () => {} } },
    }, (def) => def)
    ok('registers /toolkit-check command', commands.some((c) => c.name === 'toolkit-check'))
    const report = await commands[0].handler({})
    ok('command returns the plugin status report', typeof report === 'string' && report.startsWith('# dsh-toolkit status') && report.includes('Families:'))
    const commands2 = []
    const injectDeps = []
    apply({
        tools: { register: () => {} },
        inject: (deps, callback) => {
            injectDeps.push(deps.join(','))
            callback({ commands: { register: (def) => { commands2.push(def); return () => {} } } })
            return () => {}
        },
    }, (def) => def)
    ok('uses ctx.inject(["commands"]) when available', injectDeps.includes('commands') && commands2.some((c) => c.name === 'toolkit-check'))
}

console.log('== 2. report formatting ==')
{
    const report = formatStatus({
        plugin: { version: '9.9.9', entry: 'C:/pkg/lib/index.js' },
        families: [
            { family: 'ast', enabled: true, alwaysOn: false, expected: ['ast_search', 'ast_edit'], registered: ['ast_search'], missing: ['ast_edit'] },
            { family: 'table', enabled: true, alwaysOn: false, expected: ['table_diff'], registered: ['table_diff'], missing: [] },
            { family: 'status', enabled: true, expected: ['toolkit_check'], registered: ['toolkit_check'], missing: [] },
            { family: 'download', enabled: false, alwaysOn: false, expected: ['download'], registered: [], missing: ['download'] },
        ],
        totalExpected: 5,
        totalRegistered: 3,
        errors: [{ section: 'ast.edit', family: 'ast', message: 'cannot find module @ast-grep/napi' }],
        commands: { expected: ['checkpoint', 'rewind', 'toolkit-check'], registered: ['checkpoint', 'toolkit-check'], missing: ['rewind'], errors: ['registration refused'] },
        skills: [
            { name: 'dsh-toolkit', registered: true, error: null },
            { name: 'dsh-toolkit-ast-rules', registered: false, error: 'skills service unavailable' },
        ],
    }, [
        { name: 'yaml', available: true, error: null },
        { name: 'node:sqlite', available: false, error: 'requires Node >=23.4' },
    ])
    ok('header and version', report.startsWith('# dsh-toolkit status\nversion: 9.9.9') && report.includes('entry: C:/pkg/lib/index.js'))
    ok('totals reflect registered vs expected', report.includes('tools: 3/5 registered') && report.includes('1 family off'))
    ok('enabled family with a missing tool', report.includes('- ast: ON — 1/2 tools; missing: ast_edit'), report.split('\n').find((l) => l.startsWith('- ast:')))
    ok('fully registered family lists its tools', report.includes('- table: ON — 1/1 tools (table_diff)'))
    ok('enabled status family', report.includes('- status: ON — 1/1 tools (toolkit_check)'))
    ok('disabled family explains how to enable', report.includes('- download: OFF — 0/1 tools; switch on in the dsh-toolkit settings card'))
    ok('commands show missing values', report.includes('Commands: /checkpoint, /rewind, /toolkit-check — 2/3 registered; missing: rewind'))
    ok('skills show registration state and error', report.includes('dsh-toolkit (registered)') && report.includes('dsh-toolkit-ast-rules (NOT registered: skills service unavailable)'))
    ok('dependency probes show availability', report.includes('yaml=available') && report.includes('node:sqlite=unavailable'))
    ok('errors are listed with section and family', report.includes('ast.edit (ast): cannot find module @ast-grep/napi') && report.includes('commands: registration refused'))
    ok('mentions the switches and the always-available command', report.includes('Family switches live in the dsh-toolkit settings card and apply immediately.') && report.includes('The /toolkit-check slash command prints this report'))
    const sparse = formatStatus({})
    ok('empty snapshot still formats', /version: unknown/.test(sparse) && /Errors: none/.test(sparse))
}

console.log('== 3. status ledger ==')
{
    status.resetAll()
    status.setPluginInfo({ version: '0.14.0', entry: '/x/lib/index.js' })
    status.recordToolRegistered('ast_search')
    status.recordToolRegistered('toolkit_check')
    status.recordToolSkipped('ast_edit')
    status.recordError('ast.edit', 'ast', new Error('boom'))
    status.recordCommand('checkpoint')
    status.recordCommand('toolkit-check')
    status.expectSkill('dsh-toolkit')
    status.recordSkill('dsh-toolkit', true)
    const snap = status.snapshot()
    const ast = snap.families.find((f) => f.family === 'ast')
    ok('plugin info recorded', snap.plugin.version === '0.14.0' && snap.plugin.entry === '/x/lib/index.js')
    ok('registered and missing tools are separated', ast.registered.includes('ast_search') && ast.missing.includes('ast_edit') && !ast.registered.includes('ast_edit'))
    ok('skipped tools are tracked', ast.skipped.includes('ast_edit'))
    ok('error messages are normalized from Error objects', ast.errors.length === 1 && ast.errors[0].message === 'boom')
    ok('commands and skills reflected', snap.commands.registered.includes('checkpoint') && snap.commands.registered.includes('toolkit-check') && snap.commands.missing.includes('rewind') && snap.skills[0].registered === true)
    ok('expected tool count is 14', snap.totalExpected === 14, String(snap.totalExpected))
    ok('registered skill names helper', registeredSkillNames(snap.skills).join(',') === 'dsh-toolkit')
}

console.log('== 4. live report and dependency probes ==')
{
    status.resetAll()
    status.setPluginInfo({ version: '0.14.0' })
    const report = await buildReport()
    ok('live report is Markdown status', report.startsWith('# dsh-toolkit status') && report.includes('version: 0.14.0'))
    const deps = await probeDependencies()
    ok('probes the four runtime dependencies', deps.map((d) => d.name).join(',') === '@ast-grep/napi,yaml,node:sqlite,zstd (node:zlib)', deps.map((d) => d.name).join(','))
    ok('every probe reports availability', deps.every((d) => typeof d.available === 'boolean' && (d.available || typeof d.error === 'string')))
    ok('report includes dependency results', deps.every((d) => report.includes(`${d.name}=`)))
}

console.log('== 5. skill definitions ==')
{
    const doc = readFileSync(new URL('../docs/TOOLKIT.md', import.meta.url), 'utf8')
    const parts = splitGuide(doc)
    ok('docs split into main and ast-rules', parts.main.startsWith('# dsh-toolkit usage guide') && parts.rules.startsWith('## ast-rules') && parts.rules.length > 1000)
    const defs = skillDefinitions(doc)
    ok('two skills with expected names', defs.map((d) => d.name).join(',') === 'dsh-toolkit,dsh-toolkit-ast-rules', defs.map((d) => d.name).join(','))
    ok('main skill has the guide without the ast-rules section', defs[0].content.includes('## overview') && !defs[0].content.includes('\n## ast-rules'))
    ok('rules skill has the ast-grep guide', defs[1].content.includes('### General Process') && defs[1].content.includes('### 6. Metavariables'))
    ok('descriptions are English and non-empty', defs.every((d) => d.description.length > 60 && !/[\u3400-\u9fff]/.test(d.description)))
    ok('skill contents contain no Chinese characters', defs.every((d) => !/[\u3000-\u303f\u3400-\u9fff]/.test(d.content)))
    ok('contents do not mention the removed help tool', defs.every((d) => !d.content.includes('toolkit_help')))
    ok('invocation policy allows model and user', defs.every((d) => d.invocation.modelInvocable === true && d.invocation.userInvocable === true))
}

console.log('== 6. skill registration (fake host service) ==')
{
    const registered = []
    const effects = []
    registerSkills({
        inject(deps, callback) {
            if (!deps.includes('skills')) return () => {}
            callback({
                skills: { register: (skill) => { registered.push(skill); return () => {} } },
                effect(fn, label) { effects.push(label); return fn() },
            })
            return () => {}
        },
    }, { beacon: () => {} })
    ok('registers both skills', registered.map((s) => s.name).join(',') === 'dsh-toolkit,dsh-toolkit-ast-rules', registered.map((s) => s.name).join(','))
    ok('passes English content and invocation policy', registered.every((s) => s.content.length > 1000 && !/[\u3000-\u303f\u3400-\u9fff]/.test(s.content) && s.invocation?.modelInvocable === true))
    ok('ties each registration to a host effect', effects.length === 2 && effects.every((label) => label.startsWith('dsh-toolkit skill: ')))
    const snap = status.snapshot().skills
    ok('ledger records both as registered', snap.length === 2 && snap.every((s) => s.registered === true && s.error === null))

    registerSkills({ inject() { /* skills service never appears */ } }, { beacon: () => {} })
    ok('missing skills service is reported, not thrown', status.snapshot().skills.every((s) => s.registered === false && s.error === 'host skills service unavailable'))

    const errors = []
    registerSkills({
        inject(deps, callback) {
            callback({ skills: { register() { throw new Error('registration refused') } } })
            return () => {}
        },
    }, { beacon: () => {} })
    ok('registration failure is recorded per skill', status.snapshot().skills.every((s) => s.registered === false && /registration refused/.test(s.error)))
}

console.log('== 7. routing section ==')
{
    const { renderRouting } = await import('../lib/routing.js')
    const full = renderRouting(['table_diff', 'table_peek', 'ast_edit', 'session_read', 'checkpoint', 'download', 'toolkit_check'], { skills: ['dsh-toolkit', 'dsh-toolkit-ast-rules'] })
    ok('full mount gives title + six lines', /^## dsh-toolkit/.test(full) && (full.match(/^- /gm) ?? []).length === 6, `${(full.match(/^- /gm) ?? []).length} lines`)
    ok('resident cost stays small', Buffer.byteLength(full, 'utf8') < 1200, `${Buffer.byteLength(full, 'utf8')} B`)
    ok('advertises toolkit_check and both skills', /toolkit_check/.test(full) && /dsh-toolkit/.test(full) && /dsh-toolkit-ast-rules/.test(full) && /skill/.test(full))
    ok('does not mention the removed help tool', !/toolkit_help/.test(full))
    const only = renderRouting(['table_diff'])
    ok('only advertises mounted tools', /table_diff/.test(only) && !/ast_edit/.test(only) && !/download/.test(only) && !/session_/.test(only) && !/toolkit_check/.test(only))
    ok('no relevant tool means no section', renderRouting(['ast_dump_tree']) === '' && renderRouting([]) === '')
    ok('toolkit_check alone still gives a section', /^## dsh-toolkit\n- Plugin status/.test(renderRouting(['toolkit_check'])))
    ok('skills are advertised when registered', /load the `dsh-toolkit` skill/.test(renderRouting([], { skills: ['dsh-toolkit'] })))
}

console.log('== 8. config and family switches ==')
{
    const { normalizeConfig, familyOfTool, gateDefineTool, describeConfig, FAMILIES, FAMILY_TOOLS } = await import('../lib/configure.js')
    const cfg = normalizeConfig()
    ok('all families default on', FAMILIES.every((f) => cfg.families[f] === true), JSON.stringify(cfg.families))
    ok('status family is optional and follows the switch', FAMILIES.includes('status') && normalizeConfig({ families: { status: false } }).families.status === false && normalizeConfig({ families: { status: true } }).families.status === true)
    ok('only explicit false disables', normalizeConfig({ families: { ast: 0, session: '' } }).families.ast === true)
    ok('disabling one family only affects that family', (() => { const c = normalizeConfig({ families: { ast: false } }); return c.families.ast === false && c.families.table === true })())
    ok('tool -> family map covers every tool', Object.values(FAMILY_TOOLS).flat().every((name) => familyOfTool(name) !== 'other') && familyOfTool('toolkit_check') === 'status')
    ok('removed toolkit_help maps to other', familyOfTool('toolkit_help') === 'other')
    const seen = []
    const gate = gateDefineTool((def) => { seen.push(def.name); return def }, normalizeConfig({ families: { ast: false } }))
    gate({ name: 'ast_edit' }); gate({ name: 'table_diff' })
    ok('gate drops disabled family tools and passes the others', !seen.includes('ast_edit') && seen.includes('table_diff'), seen.join(','))
    ok('dropped tools are recorded', (() => { const c = normalizeConfig({ families: { ast: false } }); gateDefineTool(() => {}, c)({ name: 'ast_edit' }); return c.disabled.includes('ast_edit') })())
    ok('checkpoint.root only applies to non-empty strings', normalizeConfig({ checkpoint: { root: 'D:/ck' } }).checkpointRoot === 'D:/ck' && normalizeConfig({ checkpoint: { root: '  ' } }).checkpointRoot === null)
    ok('describeConfig gives a readable summary', /families=/.test(describeConfig(normalizeConfig({ families: { ast: false }, checkpoint: { root: 'D:/ck' } }))))
}

console.log('== 9. schema resident budget (bytes vs baseline) ==')
{
    const { measure } = await import('../scripts/measure-schemas.mjs')
    const report = await measure()
    const baseline = JSON.parse(readFileSync(new URL('../docs/schema-baseline.json', import.meta.url), 'utf8'))
    const pct = (now, was) => `${now >= was ? '+' : ''}${(((now - was) / was) * 100).toFixed(1)}%`
    const full = report.tools.length
    ok('tool count matches baseline when the entry is complete', full === baseline.total.tools || report.entry === 'source tree', `${full} tools (${report.entry}, baseline ${baseline.total.tools})`)
    ok('total schema bytes within baseline +5%', report.total.bytes <= Math.ceil(baseline.total.bytes * 1.05), `${report.total.bytes} B vs ${baseline.total.bytes} B (${pct(report.total.bytes, baseline.total.bytes)})`)
    const over = report.tools.filter((t) => {
        const was = baseline.tools.find((x) => x.name === t.name)
        return was !== undefined && t.bytes > Math.ceil(was.bytes * 1.10)
    })
    ok('no single tool grew more than 10%', over.length === 0, over.map((t) => `${t.name} ${t.bytes} > ${Math.ceil(baseline.tools.find((x) => x.name === t.name).bytes * 1.1)}`).join('; ') || 'none')
    ok('every new tool has an explicit family', report.families.other === undefined, Object.keys(report.families).join(','))
    const biggest = [...report.tools].sort((a, b) => b.bytes - a.bytes).slice(0, 4).map((t) => `${t.name} ${t.bytes}`).join(', ')
    console.log(`  (total ${report.total.bytes} B ~${report.total.approximateTokens} tok; largest: ${biggest})`)
    console.log(`  (on-demand doc docs/TOOLKIT.md ${report.onDemand?.bytes ?? '?'} B — paid only when a skill is loaded)`)
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
