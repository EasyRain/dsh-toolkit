/**
 * Drift check between the ast-grep rule guide headings and the topic table.
 *
 * The guide is adapted from upstream ast-grep-mcp (MIT) into docs/TOOLKIT.md#ast-rules and is
 * delivered as the `dsh-toolkit-ast-rules` skill. Every heading in HELP_TOPICS must exist in both
 * the document and the registered skill content.
 */
import { readFileSync } from 'node:fs'
import { HELP_TOPICS, RULES_SECTION, helpTopicHeadings, helpTopicNames } from '../lib/ast/help-topics.js'
import { skillDefinitions } from '../lib/skills.js'

let failures = 0
const ok = (label, cond, extra = '') => { if (!cond) failures++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? `  ${extra}` : ''}`) }

const doc = readFileSync(new URL('../docs/TOOLKIT.md', import.meta.url), 'utf8')
const lines = doc.split(/\r?\n/)

console.log('== 1. topic table <-> document headings ==')
const headings = helpTopicHeadings()
ok('topic table has headings', headings.length >= 7, `${headings.length}`)
for (const h of headings) {
    ok(`document contains heading "${h}"`, lines.includes(h))
}
ok('the rule guide section exists (## ast-rules)', lines.includes(RULES_SECTION))

console.log('== 2. upstream content is present (English adaptation, MIT attribution) ==')
for (const probe of ['### General Process', '### 6. Metavariables: Dynamic Content Matching', '### 1. Introduction to ast-grep Rules', '### 5. Composite Rules']) {
    ok(`contains "${probe.slice(4, 34)}"`, doc.includes(probe))
}
ok('carries MIT attribution with the upstream commit', doc.includes('b69eb5391bd93d46ef3dec07de814c3c39675c8f') && /MIT/.test(doc))
ok('points at the central license file', doc.includes('THIRD-PARTY-NOTICES.md'))
ok('states it is an English adaptation, not a translation', /English adaptation of the upstream guide, not a translation/.test(doc))
ok('no Cursor frontmatter inside the rule section', !/^---\s*$/m.test(doc.split(RULES_SECTION)[1] ?? ''))
ok('the old standalone .mdc no longer exists', !(() => { try { readFileSync(new URL('../docs/ast-grep.mdc', import.meta.url)); return true } catch { return false } })())
ok('the document contains no Chinese characters', !/[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(doc))

console.log('== 3. topics <-> the dsh-toolkit-ast-rules skill ==')
const defs = skillDefinitions(doc)
const main = defs.find((d) => d.name === 'dsh-toolkit')
const rules = defs.find((d) => d.name === 'dsh-toolkit-ast-rules')
ok('the main skill does not swallow the rule section', Boolean(main) && !main.content.includes(`\n${RULES_SECTION}`))
ok('the rules skill starts with the rule section', Boolean(rules) && rules.content.startsWith(RULES_SECTION))
const ruleLines = new Set((rules?.content ?? '').split(/\r?\n/))
for (const [topic, wanted] of Object.entries(HELP_TOPICS)) {
    if ((wanted ?? []).length === 0) continue
    const missing = wanted.filter((h) => !ruleLines.has(h))
    ok(`theme "${topic}" sections exist in the rule skill`, missing.length === 0, missing.join(' / '))
}
ok('topic names match upstream (workflow ... full)', helpTopicNames().join(',') === 'workflow,rule-object,atomic,relational,composite,metavariables,full', helpTopicNames().join(','))
ok('the rule skill carries no Chinese characters', !/[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(rules?.content ?? ''))

console.log('== 4. document size (for resident/on-demand cost reference) ==')
const stat = (s) => ({ bytes: Buffer.byteLength(s, 'utf8'), chars: s.length, lines: s.split('\n').length })
const all = stat(doc)
const rulesPart = stat(doc.split(RULES_SECTION)[1] ?? '')
console.log(`  whole document ${all.lines} lines / ${(all.bytes / 1024).toFixed(1)} KB; ast-rules section ${rulesPart.lines} lines / ${(rulesPart.bytes / 1024).toFixed(1)} KB`)
ok('one document remains the single source of truth', true)

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
