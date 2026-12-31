/**
 * toolkit_check — reports the plugin's functional status (replaces the old toolkit_help).
 *
 * The old on-demand help tool was never called in practice; documentation now ships as host
 * skills (`dsh-toolkit`, `dsh-toolkit-ast-rules`). What agents and users still need is a quick
 * health check: which tool families are enabled, which tools actually registered, what failed,
 * whether the slash commands and skills are present, and whether optional dependencies load.
 *
 * Status comes from the in-memory ledger in `lib/status.js`, filled by the real registration
 * path in `lib/index.js` — so this reports facts, not configuration guesses.
 *
 * The tool belongs to the optional `status` family (off by default in the settings schema), so it
 * is not resident unless enabled. The `/toolkit-check` slash command is always registered instead:
 * commands cost no model-tool schema and give the user the same report on demand.
 */
import { snapshot, recordCommand, recordCommandError } from '../status.js'

export const name = 'dsh-toolkit-check'
export const inject = ['tools']

/** Probe the optional runtime pieces the families rely on. Never throws. */
export async function probeDependencies() {
    const probe = async (specifier) => {
        try {
            await import(specifier)
            return { name: specifier, available: true, error: null }
        }
        catch (error) {
            return { name: specifier, available: false, error: error instanceof Error ? error.message : String(error) }
        }
    }
    const results = []
    results.push(await probe('@ast-grep/napi'))
    results.push(await probe('yaml'))
    try {
        await import('node:sqlite')
        results.push({ name: 'node:sqlite', available: true, error: null })
    }
    catch (error) {
        results.push({
            name: 'node:sqlite',
            available: false,
            error: `${error instanceof Error ? error.message : String(error)} (requires Node >=23.4, or 22.5+ with --experimental-sqlite)`,
        })
    }
    try {
        const zlib = await import('node:zlib')
        results.push({
            name: 'zstd (node:zlib)',
            available: typeof zlib.zstdDecompressSync === 'function',
            error: typeof zlib.zstdDecompressSync === 'function' ? null : 'node:zlib has no zstdDecompressSync',
        })
    }
    catch (error) {
        results.push({ name: 'zstd (node:zlib)', available: false, error: error instanceof Error ? error.message : String(error) })
    }
    return results
}

/** Pure formatter: ledger snapshot + dependency probes -> Markdown status report. */
export function formatStatus(data, dependencies = []) {
    const plugin = data?.plugin ?? {}
    const lines = ['# dsh-toolkit status']
    if (plugin.version) {
        lines.push(`version: ${plugin.version}`)
        if (plugin.entry) lines.push(`entry: ${plugin.entry}`)
    }
    else {
        lines.push('version: unknown (plugin entry has not completed registration in this process)')
    }
    const families = Array.isArray(data?.families) ? data.families : []
    const off = families.filter((item) => !item.enabled).length
    lines.push(`tools: ${data?.totalRegistered ?? 0}/${data?.totalExpected ?? 0} registered${off > 0 ? `; ${off} famil${off === 1 ? 'y' : 'ies'} off` : ''}`)
    lines.push('', 'Families:')
    for (const item of families) {
        const expected = item.expected ?? []
        const registered = item.registered ?? []
        const missing = item.missing ?? []
        let state
        if (!item.enabled) state = `OFF — 0/${expected.length} tools; switch on in the dsh-toolkit settings card`
        else if (missing.length === 0) state = `ON — ${registered.length}/${expected.length} tools${registered.length > 0 ? ` (${registered.join(', ')})` : ''}`
        else state = `ON — ${registered.length}/${expected.length} tools; missing: ${missing.join(', ')}`
        lines.push(`- ${item.family}: ${state}`)
    }
    const commands = data?.commands ?? { expected: [], registered: [], missing: [] }
    lines.push('')
    lines.push(`Commands: ${commands.expected.map((c) => `/${c}`).join(', ') || '(none)'} — ${commands.registered?.length ?? 0}/${commands.expected?.length ?? 0} registered${(commands.missing?.length ?? 0) > 0 ? `; missing: ${commands.missing.join(', ')}` : ''}`)
    const skills = Array.isArray(data?.skills) ? data.skills : []
    if (skills.length === 0) {
        lines.push('Skills: none recorded')
    }
    else {
        lines.push(`Skills: ${skills.map((s) => (s.registered ? `${s.name} (registered)` : `${s.name} (NOT registered${s.error ? `: ${s.error}` : ''})`)).join('; ')}`)
    }
    if (dependencies.length > 0) {
        lines.push(`Dependencies: ${dependencies.map((d) => (d.available ? `${d.name}=available` : `${d.name}=unavailable${d.error ? ` (${String(d.error).slice(0, 140)})` : ''}`)).join('; ')}`)
    }
    const errors = Array.isArray(data?.errors) ? data.errors : []
    const commandErrors = commands.errors ?? []
    if (errors.length === 0 && commandErrors.length === 0) {
        lines.push('Errors: none')
    }
    else {
        lines.push('Errors:')
        for (const error of errors) lines.push(`- ${error.section} (${error.family}): ${error.message}`)
        for (const message of commandErrors) lines.push(`- commands: ${message}`)
    }
    lines.push('', 'Family switches live in the dsh-toolkit settings card and apply immediately.',
        'The /toolkit-check slash command prints this report to the user and stays available when the status family is off.')
    return lines.join('\n')
}

/** Gather the current report. */
export async function buildReport() {
    return formatStatus(snapshot(), await probeDependencies())
}

export function tools(defineTool) {
    return [
        defineTool({
            name: 'toolkit_check',
            description:
                'Check the dsh-toolkit plugin status: which tool families are enabled, which tools actually registered, ' +
                'which are missing or failed to load, registration errors, slash commands, loaded skills, and optional ' +
                'dependency probes. Call this when a dsh-toolkit tool is missing or a call fails unexpectedly, before ' +
                'relying on a family, or to tell the user how to enable one.',
            parameters: {},
            output: {
                schema: { type: 'string', description: 'Plugin status report in Markdown.' },
                render: (_args, value) => [{ type: 'text', text: String(value) }],
            },
            async execute() {
                return await buildReport()
            },
        }),
    ]
}

/**
 * Register the always-available `/toolkit-check` slash command. Commands are user-facing and do not
 * add a model tool schema. Registration failures are recorded in the ledger instead of thrown.
 */
export function registerCheckCommand(ctx, { beacon = () => {} } = {}) {
    const register = (scope) => {
        let service
        try {
            service = scope?.commands
            if (!service && typeof scope?.get === 'function') service = scope.get('commands')
        }
        catch { service = undefined }
        if (!service || typeof service.register !== 'function') return false
        try {
            service.register({
                name: 'toolkit-check',
                description: 'Show dsh-toolkit plugin status: enabled families, registered tools, load errors, slash commands, skills and dependency probes.',
                async handler() {
                    return await buildReport()
                },
            })
            try { recordCommand('toolkit-check') } catch { /* ledger is best-effort */ }
            try { beacon('check: /toolkit-check command registered') } catch { /* diagnostics only */ }
            return true
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            try { recordCommandError(message) } catch { /* ledger is best-effort */ }
            try { beacon(`check: /toolkit-check command registration FAILED: ${message}`) } catch { /* diagnostics only */ }
            return false
        }
    }
    try {
        if (typeof ctx?.inject === 'function') {
            ctx.inject(['commands'], (commandCtx) => { register(commandCtx) })
            return true
        }
        return register(ctx)
    }
    catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        try { recordCommandError(message) } catch { /* ledger is best-effort */ }
        try { beacon(`check: /toolkit-check command registration FAILED: ${message}`) } catch { /* diagnostics only */ }
        return false
    }
}

export function apply(ctx, defineTool, options = {}) {
    const list = tools(defineTool)
    for (const tool of list) ctx.tools.register(tool)
    registerCheckCommand(ctx, { beacon: options?.beacon })
    return list.length
}
