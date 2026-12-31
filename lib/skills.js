/**
 * Register the plugin's usage guide as host skills.
 *
 * The old `toolkit_help` tool was never called; instead the same guide is registered as two
 * in-memory skills so the host's skill catalog advertises it and agents load the instructions only
 * when they need them:
 *   - `dsh-toolkit`              — tool selection, per-family usage, pitfalls, version notes
 *   - `dsh-toolkit-ast-rules`    — the ast-grep rule guide (adapted from ast-grep-mcp, MIT)
 *
 * Both skills read `docs/TOOLKIT.md` (separated by the `## ast-rules` heading). Registration is
 * best-effort: a host without a skills service simply reports "not registered" in `toolkit_check`.
 */
import { readFileSync } from 'node:fs'
import { expectSkill, recordSkill, resetSkills } from './status.js'

const DOC_URL = new URL('../docs/TOOLKIT.md', import.meta.url)

export const SKILLS = Object.freeze([
    {
        name: 'dsh-toolkit',
        part: 'main',
        description:
            'Usage guide and pitfalls for the dsh-toolkit plugin tools (table_diff, ast_search, ast_edit, session_*, ' +
            'checkpoint, download, file, toolkit_check). Use when the user asks about dsh-toolkit capabilities, how to ' +
            'choose or use these tools, how to interpret their output, or when a result looks surprising (0 results, ' +
            'warnings, refusals, limits). Also covers sandbox behavior, version support, and environment variables.',
        whenToUse:
            'Before using table_diff, ast_edit, checkpoint, download, or file in an unfamiliar workspace, or when ' +
            'explaining what dsh-toolkit can do. The companion skill dsh-toolkit-ast-rules covers ast-grep YAML rules.',
    },
    {
        name: 'dsh-toolkit-ast-rules',
        part: 'ast-rules',
        description:
            'ast-grep rule guide adapted from ast-grep-mcp (MIT): rule object structure, atomic, relational and ' +
            'composite rules, metavariables, and a workflow for writing and testing rules with ast_test_rule, ' +
            'ast_search, ast_dump_tree and ast_edit. Use before writing or debugging complex ast-grep YAML rules.',
        whenToUse:
            'Before writing or debugging an ast-grep YAML rule, or when ast_search/ast_edit patterns return ' +
            'unexpected results.',
    },
])

/** Split docs/TOOLKIT.md into the main guide and the ast-rules section. */
export function splitGuide(docText) {
    const text = String(docText ?? '')
    const match = /^## ast-rules[ \t]*$/m.exec(text)
    if (!match) return { main: text.trim(), rules: null }
    return { main: text.slice(0, match.index).trim(), rules: text.slice(match.index).trim() }
}

/** Build the skill definitions (content only; no host call). */
export function skillDefinitions(docText) {
    const parts = splitGuide(docText)
    return SKILLS.map((def) => {
        const content = def.part === 'main' ? parts.main : parts.rules
        return {
            name: def.name,
            description: def.description,
            whenToUse: def.whenToUse,
            invocation: { modelInvocable: true, userInvocable: true },
            content: content ?? '',
        }
    })
}

/**
 * Register the skills through the host's skills service. `ctx.inject(['skills'], ...)` is the
 * cordis-safe way to wait for the service; failures only affect this feature.
 */
export function registerSkills(ctx, { beacon = () => {} } = {}) {
    resetSkills()
    for (const def of SKILLS) {
        expectSkill(def.name)
        recordSkill(def.name, false, 'host skills service unavailable')
    }
    try {
        ctx.inject(['skills'], (skillsCtx) => {
            try {
                const skills = (() => {
                    try { return skillsCtx.skills } catch { /* fall through to get() */ }
                    try { return typeof skillsCtx.get === 'function' ? skillsCtx.get('skills') : undefined } catch { return undefined }
                })()
                if (!skills || typeof skills.register !== 'function') {
                    for (const def of SKILLS) recordSkill(def.name, false, 'skills service has no register()')
                    beacon('skills: service present but register() is unavailable')
                    return
                }
                let docText
                try {
                    docText = readFileSync(DOC_URL, 'utf8')
                }
                catch (error) {
                    const message = `docs/TOOLKIT.md is unreadable: ${error instanceof Error ? error.message : String(error)}`
                    for (const def of SKILLS) recordSkill(def.name, false, message)
                    beacon(`skills: ${message}`)
                    return
                }
                const definitions = skillDefinitions(docText)
                for (const def of SKILLS) {
                    const definition = definitions.find((item) => item.name === def.name)
                    if (!definition || definition.content === '') {
                        recordSkill(def.name, false, def.part === 'rules' || def.part === 'ast-rules' ? 'docs/TOOLKIT.md has no ## ast-rules section' : 'docs/TOOLKIT.md is empty')
                        continue
                    }
                    try {
                        const register = () => skills.register({
                            name: definition.name,
                            description: definition.description,
                            whenToUse: definition.whenToUse,
                            invocation: definition.invocation,
                            content: definition.content,
                        })
                        if (typeof skillsCtx.effect === 'function') skillsCtx.effect(register, `dsh-toolkit skill: ${definition.name}`)
                        else register()
                        recordSkill(def.name, true, null)
                        beacon(`skills: registered ${definition.name} (${Buffer.byteLength(definition.content, 'utf8')} B)`)
                    }
                    catch (error) {
                        const message = error instanceof Error ? error.message : String(error)
                        recordSkill(def.name, false, message)
                        beacon(`skills: ${def.name} registration FAILED: ${message}`)
                    }
                }
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                for (const def of SKILLS) recordSkill(def.name, false, message)
                beacon(`skills: registration FAILED: ${message}`)
            }
        })
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        for (const def of SKILLS) recordSkill(def.name, false, message)
        beacon(`skills: inject(['skills']) FAILED: ${message}`)
    }
}

/** Registered skill names (used by the routing section). */
export function registeredSkillNames(snapshotSkills) {
    return (Array.isArray(snapshotSkills) ? snapshotSkills : []).filter((skill) => skill.registered).map((skill) => skill.name)
}
