/**
 * Documented claims <-> actual behavior: node test/docs-claims-selftest.mjs
 *
 * `docs/TOOLKIT.md` is hand-written (now delivered as host skills) and can drift from the code.
 * This check turns mechanically verifiable claims into assertions:
 *
 *  A. Tool list: tools named in the docs are registered; registered tools are documented
 *  B. Rule guide: topic table, docs and the ast-rules skill agree
 *  C. Parameter names quoted in the docs exist in the implementation
 *  D. Numbers in the docs match code constants
 *  E. Removed things no longer appear in the docs
 *  F. Output phrases quoted by the docs exist in the code
 *  G. README test counts and badges match the number of self-test files
 *  H. Schema size numbers in schema-measurement.md match docs/schema-baseline.json
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'

const here = new URL('.', import.meta.url)
const PKG = new URL('..', here)
let failures = 0
const ok = (label, cond, extra = '') => { if (!cond) failures++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? `  ${extra}` : ''}`) }
const read = (rel) => readFileSync(new URL(rel, PKG), 'utf8')

const DOC = read('docs/TOOLKIT.md')
const DOC_SELF = DOC.split('## ast-rules')[0] // only our own guide; ast-rules is the adapted upstream section
const code = {
    search: read('lib/search.js'),
    edit: read('lib/ast/edit.js'),
    glob: read('lib/glob.js'),
    checkpoint: read('lib/checkpoint/index.js'),
    session: read('lib/session/index.js'),
    tablediff: read('lib/tablediff/index.js'),
    adapters: read('lib/tablediff/adapters.js'),
    entry: read('lib/index.js'),
    check: read('lib/check/index.js'),
    skills: read('lib/skills.js'),
    topics: read('lib/ast/help-topics.js'),
}
const ALL_CODE = Object.values(code).join('\n')

console.log('== A. tool list ==')
// Take the registered tools from the installed copy (dependencies resolve); fall back to skip.
let registered = []
try {
    const mod = await import(pathToFileURL(join(homedir(), '.dsh/profiles/desktop/node_modules/dsh-toolkit/lib/index.js')).href)
    const captured = []
    const registry = { register: (t) => captured.push(t) }
    const ctx = {
        tools: registry,
        get(name) { return name === 'tools' ? registry : name === 'commands' ? { register: () => {} } : undefined },
        logger: { warn: () => {} }, on: () => {}, effect: () => {},
        inject: (_deps, cb) => { try { cb(ctx) } catch { /* optional services missing */ } },
    }
    await mod.apply(ctx, {})
    registered = captured.map((t) => t.name)
} catch { /* install copy unavailable */ }
if (registered.length === 0) {
    console.log('  SKIP: install copy unavailable; tool-list checks skipped (the source tree cannot register for the host)')
} else {
    const docTools = [...new Set([...DOC.matchAll(/`((?:table|ast|session|checkpoint|toolkit)_[a-z_]+)`/g)].map((m) => m[1]))]
    const phantom = docTools.filter((t) => !registered.includes(t))
    ok('every tool named in the docs exists', phantom.length === 0, phantom.join(',') || `${docTools.length} all known`)
    const undocumented = registered.filter((t) => !DOC.includes(t))
    ok('every registered tool appears in the docs', undocumented.length === 0, undocumented.join(',') || `${registered.length} all documented`)
    ok('docs claim 14 tools, and 14 are registered (the bash/shell family is gone)', /14 tools in total/.test(DOC) && registered.length === 14, `actual ${registered.length}`)
    const families = {
        ast: ['ast_search', 'ast_dump_tree', 'ast_test_rule', 'ast_edit'],
        session: ['session_list', 'session_read', 'session_diff', 'session_export'],
        checkpoint: ['checkpoint'],
        table: ['table_diff', 'table_peek'],
        download: ['download'],
        file: ['file'],
    }
    for (const [fam, names] of Object.entries(families)) {
        const actual = names.filter((n) => registered.includes(n)).length
        ok(`${fam} family: ${names.length} listed, ${actual} registered`, actual === names.length, actual === names.length ? '' : registered.join(','))
        ok(`${fam} family tools are in the docs`, names.every((n) => DOC.includes(n)), names.filter((n) => !DOC.includes(n)).join(','))
    }
    ok('toolkit_check is registered in the optional status family when measurement enables all families', registered.includes('toolkit_check'))
    ok('toolkit_help is no longer registered', !registered.includes('toolkit_help'))
    ok('both skills are implemented', /'dsh-toolkit'/.test(code.skills) && /'dsh-toolkit-ast-rules'/.test(code.skills))
    ok('README.md documents toolkit_check and the skills', ['toolkit_check', 'dsh-toolkit-ast-rules'].every((t) => read('README.md').includes(t)))
    ok('README.zh-CN.md documents toolkit_check', read('README.zh-CN.md').includes('toolkit_check'))
}

console.log('== B. rule guide topics <-> docs <-> skill ==')
{
    const ruleTopics = [...code.topics.matchAll(/^\s{4}'?([a-z-]+)'?: \[/gm)].map((m) => m[1])
    ok('rule topics match upstream', ruleTopics.join(',') === 'workflow,rule-object,atomic,relational,composite,metavariables,full', ruleTopics.join(','))
    ok('docs list the rule topics', /workflow\/rule-object\/atomic\/relational\/composite\/metavariables\/full/.test(DOC))
    ok('the rule guide ships as the dsh-toolkit-ast-rules skill', /part: 'ast-rules'/.test(code.skills) && /'dsh-toolkit-ast-rules'/.test(code.skills))
    ok('the guide no longer mentions the removed help tool', !DOC.includes('toolkit_help'))
    ok('the guide no longer mentions lib/help', !DOC.includes('lib/help'))
}

console.log('== C. parameter names quoted in the docs exist ==')
{
    const params = {
        table_diff: ['keyField', 'valueField', 'keyHints', 'valueHints', 'mapA', 'mapB', 'mapAFrom', 'mapATo', 'mapMode', 'only', 'filter', 'ci', 'trim', 'limit', 'query', 'format'],
        checkpoint: ['exclude', 'maxCopyBytes', 'maxCopyTotal', 'maxFiles', 'confirm', 'files', 'pruneExtra', 'keep', 'drop', 'sessionKey', 'path', 'limit'],
        session_diff: ['maxItems'],
        ast_edit: ['paths', 'ops', 'action', 'stagedId'],
        ast_dump_tree: ['code', 'language', 'format', 'max_nodes', 'max_depth'],
        ast_search: ['source', 'paths', 'pattern', 'language', 'capture_names', 'max_matches', 'max_match_chars'],
        ast_test_rule: ['code', 'yaml'],
    }
    let missing = 0
    for (const [tool, names] of Object.entries(params)) {
        for (const n of names) {
            if (!ALL_CODE.includes(n)) { missing += 1; console.log(`    !! ${tool}.${n} not found in code`) }
        }
    }
    ok(`all ${Object.values(params).flat().length} parameter names referenced in the docs exist in code`, missing === 0)
    ok('docs mention only=added|removed|changed and the implementation agrees', /only=added\|removed\|changed/.test(DOC) && /only = 'all'/.test(code.tablediff))
    ok('docs mention mapMode values that exist in the implementation', /first.*last.*all/s.test(DOC) && /mapMode/.test(ALL_CODE) && /'all'/.test(ALL_CODE))
}

console.log('== D. numbers in the docs vs code constants ==')
{
    const pairs = [
        ['>300 MB text sources refused', /300 MB are refused/, /MAX_TEXT_BYTES = 300 \* 1024 \* 1024/, 'adapters'],
        ['per-file copy limit 1 MB', /default 1 MB/, /MAX_COPY_BYTES = 1024 \* 1024/, 'checkpoint'],
        ['copy total limit 50 MB', /default 50 MB/, /MAX_COPY_TOTAL = 50 \* 1024 \* 1024/, 'checkpoint'],
        ['journal skips >20 MB', />20 MB are skipped/, /20 \* 1024 \* 1024/, 'checkpoint'],
        ['journal keeps at most 200 entries', /at most 200 entries are kept/, /JOURNAL_MAX = 200/, 'checkpoint'],
        ['SQLite lists the first 25 tables', /first 25 are listed/, /slice\(0, 25\)/, 'adapters'],
        ['default display limit 50', /default 50/, /limit = 50/, 'tablediff'],
        ['matches ≤200', /matches ≤200/, /MAX_MATCHES = 200/, 'search'],
        ['single text ≤20k characters', /single text ≤20k characters/, /MAX_MATCH_CHARS = 20_000/, 'search'],
        ['inline source 2M characters', /inline source 2M characters/, /MAX_SOURCE_CHARS = 2_000_000/, 'search'],
        ['tree nodes ≤5000', /tree nodes ≤5000/, /MAX_TREE_NODES = 5_000/, 'search'],
        ['rule YAML ≤200KB', /rule YAML ≤200KB/, /MAX_RULE_YAML_CHARS = 200_000/, 'search'],
    ]
    for (const [label, docRx, codeRx, file] of pairs) {
        ok(`number agrees: ${label}`, docRx.test(DOC_SELF) && codeRx.test(code[file]), docRx.test(DOC_SELF) ? '' : '(this sentence is gone from the docs)')
    }
}

console.log('== E. removed things must not reappear in the docs ==')
{
    for (const token of ['DSH_AST_GREP_BINARY', 'binaryPath']) {
        ok(`whole document no longer mentions "${token}"`, !DOC.includes(token))
    }
    for (const token of ['@ast-grep/cli', 'fast-glob', 'ast-grep.mdc', 'NOTICE.md', 'LICENSE.dsh-ast-grep', 'AST_GREP_MCP_LICENSE.txt']) {
        ok(`our own guide no longer mentions "${token}"`, !DOC_SELF.includes(token))
    }
    ok('the code really has no binary probe', !code.search.includes('DSH_AST_GREP_BINARY') && !code.edit.includes('DSH_AST_GREP_BINARY'))
}

console.log('== F. output phrases quoted by the docs really exist in code ==')
{
    const quotes = [
        ['glob merge note', 'merged', code.tablediff + code.adapters],
        ['NOT COMPARABLE (not "no differences")', 'NOT COMPARABLE', code.tablediff + code.adapters],
        ['⚠⚠ warning symbol', '⚠⚠', code.tablediff + code.session],
        ['last-resolution bracket', '[last resolved by caller workspace', code.session],
        ['bad-frame warning', 'failed to decode', code.session],
        ['snapshot size echo', 'copied', code.checkpoint],
        ['copy budget surfaced', 'copy budget exhausted', code.checkpoint],
        ['hashOnly surfaced', 'hashOnly', code.checkpoint],
        ['list truncation surfaced', 'file-count limit', code.checkpoint],
        ['not-stored rollback hint', 'not-stored', code.checkpoint],
        ['/checkpoint command', '/checkpoint', code.checkpoint],
        ['/rewind command', '/rewind', code.checkpoint],
        ['stagedId report', 'stagedId', code.edit],
        ['toolkit_check family', 'toolkit_check', code.check],
        ['skills registration', 'dsh-toolkit-ast-rules', code.skills],
    ]
    for (const [label, needle, hay] of quotes) {
        ok(`exists in code: ${label}`, hay.includes(needle))
    }
}

console.log('== G. README counts and badges ==')
{
    const tests = readdirSync(new URL('test/', PKG)).filter((f) => f.endsWith('-selftest.mjs')).length
    for (const file of ['README.md', 'README.zh-CN.md']) {
        const t = read(file)
        const en = file === 'README.md'
        const claim = en ? /(\d+) \*-selftest\.mjs suites/ : /共 (\d+) 份 \*-selftest\.mjs/
        const m = t.match(claim)
        ok(`${file} test count matches actual (${tests})`, m && Number(m[1]) === tests, m ? `wrote ${m[1]}` : '(sentence not found)')
        const badge = t.match(/tests-(\d+)%20suites/)
        ok(`${file} badge count matches actual`, badge && Number(badge[1]) === tests, badge ? `badge ${badge[1]}` : '(badge not found)')
    }
}

console.log('== H. schema size numbers vs docs/schema-baseline.json ==')
{
    const baseline = JSON.parse(read('docs/schema-baseline.json'))
    const sm = read('docs/schema-measurement.md')
    const fmt = (n) => n.toLocaleString('en-US')
    ok(`schema-measurement.md tool schema total = baseline (${fmt(baseline.total.bytes)})`, sm.includes(fmt(baseline.total.bytes)))
    ok(`schema-measurement.md resident total = baseline (${fmt(baseline.resident.bytes)})`, sm.includes(fmt(baseline.resident.bytes)))
    ok(`schema-measurement.md on-demand size = baseline (${fmt(baseline.onDemand.bytes)})`, sm.includes(fmt(baseline.onDemand.bytes)))
    const drifted = Object.entries(baseline.families).filter(([fam, v]) => !sm.includes(`${fam}\` ${fmt(v.bytes)} B`))
    ok('schema-measurement.md family subtotals = baseline', drifted.length === 0, drifted.map(([f, v]) => `${f} expected ${fmt(v.bytes)}`).join('; ') || `${Object.keys(baseline.families).length} all match`)
    ok('schema-current.json has the same format version as baseline', JSON.parse(read('docs/schema-current.json')).format === baseline.format)
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
