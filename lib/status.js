/**
 * In-memory registration ledger for `toolkit_check`.
 *
 * The plugin registers each family through a scoped context (`lib/index.js`), and a family can be
 * disabled in settings or fail to load (missing optional dependency, bad host version). This module
 * records what actually happened during the last apply/refresh so `toolkit_check` can report facts
 * instead of guessing from configuration.
 *
 * It holds only process-local bookkeeping; it never touches settings or session data.
 */
import { FAMILIES, FAMILY_TOOLS, familyEnabled, familyOfTool } from './configure.js'

/** Slash commands the plugin aims to register (through the checkpoint family). */
export const EXPECTED_COMMANDS = Object.freeze(['checkpoint', 'rewind'])

function emptyState() {
    return {
        plugin: { version: null, build: null, entry: null },
        registered: new Set(),
        skipped: new Set(),
        errors: [],
        commands: new Set(),
        commandErrors: [],
        skills: new Map(),
    }
}

let state = emptyState()

/** Start a fresh apply/refresh: forget tool/command results and errors, keep skill + plugin info. */
export function resetRegistration() {
    state.registered = new Set()
    state.skipped = new Set()
    state.errors = []
    state.commands = new Set()
    state.commandErrors = []
}

export function setPluginInfo({ version = null, build = null, entry = null } = {}) {
    state.plugin = { version, build, entry }
}

export function recordToolRegistered(name) {
    const tool = String(name ?? '')
    if (tool !== '') state.registered.add(tool)
}

/** A tool that was deliberately not registered because its family is switched off. */
export function recordToolSkipped(name) {
    const tool = String(name ?? '')
    if (tool !== '') state.skipped.add(tool)
}

/** A family section failed to load/register. `section` is a stable id such as `ast.search`. */
export function recordError(section, family, message) {
    const text = message instanceof Error ? message.message : String(message ?? 'unknown error')
    state.errors.push({
        section: String(section ?? 'unknown'),
        family: String(family ?? 'other'),
        message: text,
    })
}

export function recordCommand(name) {
    const command = String(name ?? '')
    if (command !== '') state.commands.add(command)
}

export function recordCommandError(message) {
    state.commandErrors.push(String(message ?? 'unknown error'))
}

/** Pre-seed a skill as not registered; the skills registration then flips it. */
export function expectSkill(name) {
    const skill = String(name ?? '')
    if (skill === '') return
    if (!state.skills.has(skill)) state.skills.set(skill, { registered: false, error: null })
}

export function recordSkill(name, registered, error = null) {
    const skill = String(name ?? '')
    if (skill === '') return
    state.skills.set(skill, { registered: Boolean(registered), error: error === null ? null : String(error) })
}

export function resetSkills() {
    state.skills = new Map()
}

/** Read-only snapshot for the check tool and tests. */
export function snapshot() {
    const registeredTools = [...state.registered]
    const families = FAMILIES.map((family) => {
        const expected = [...(FAMILY_TOOLS[family] ?? [])]
        const registered = expected.filter((name) => state.registered.has(name))
        const missing = expected.filter((name) => !state.registered.has(name))
        return {
            family,
            enabled: family === 'status' ? true : familyEnabled(family),
            alwaysOn: family === 'status',
            expected,
            registered,
            missing,
            skipped: expected.filter((name) => state.skipped.has(name)),
            errors: state.errors.filter((item) => item.family === family),
        }
    })
    const skillList = [...state.skills.entries()].map(([name, info]) => ({
        name,
        registered: Boolean(info.registered),
        error: info.error ?? null,
    }))
    return {
        plugin: { ...state.plugin },
        families,
        totalExpected: FAMILIES.reduce((sum, family) => sum + (FAMILY_TOOLS[family]?.length ?? 0), 0),
        totalRegistered: registeredTools.filter((name) => familyOfTool(name) !== 'other').length,
        errors: state.errors.map((item) => ({ ...item })),
        commands: {
            expected: [...EXPECTED_COMMANDS],
            registered: EXPECTED_COMMANDS.filter((name) => state.commands.has(name)),
            missing: EXPECTED_COMMANDS.filter((name) => !state.commands.has(name)),
            errors: [...state.commandErrors],
        },
        skills: skillList,
    }
}

/** Reset everything (used by tests). */
export function resetAll() {
    state = emptyState()
}
