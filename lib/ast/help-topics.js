/**
 * Section table for the ast-grep rule guide (zero dependencies, so the drift check stays cheap).
 *
 * The guide is adapted from upstream `ast-grep-mcp` (MIT) and merged into `docs/TOOLKIT.md`
 * as the `## ast-rules` section. Code, property names and YAML examples are kept verbatim;
 * attribution and adaptation notes are at the top of that section.
 *
 * ⚠️ If a heading in that section changes, update the strings here — `test/help-topics-selftest.mjs`
 * checks each heading against the document.
 */

/** The whole `## ast-rules` section */
export const RULES_SECTION = '## ast-rules'

/** Topic -> headings included in that topic (exact match against a full line in the document) */
export const HELP_TOPICS = Object.freeze({
    workflow: ['### General Process', '### Tips for Writing Rules', '### Rule Development Process'],
    'rule-object': [
        '### 1. Introduction to ast-grep Rules',
        '### 2. Anatomy of an ast-grep Rule Object',
    ],
    atomic: ['### 3. Atomic Rules: Fundamental Matching Building Blocks'],
    relational: ['### 4. Relational Rules: Contextual and Hierarchical Matching'],
    composite: ['### 5. Composite Rules: Logical Combination of Conditions'],
    metavariables: ['### 6. Metavariables: Dynamic Content Matching'],
    full: [],
})

/** Upstream provenance (for attribution and version checks) */
export const HELP_SOURCE = Object.freeze({
    url: 'https://github.com/ast-grep/ast-grep-mcp/blob/main/ast-grep.mdc',
    commit: 'b69eb5391bd93d46ef3dec07de814c3c39675c8f',
    license: 'MIT',
    /** The guide is adapted (English, headings adjusted) into docs/TOOLKIT.md#ast-rules */
    mergedInto: 'docs/TOOLKIT.md#ast-rules',
    adapted: true,
})

/** All headings referenced by topics (for tests/diagnostics) */
export function helpTopicHeadings() {
    return [...new Set(Object.values(HELP_TOPICS).flat())]
}

/** Topic names (for tests/diagnostics) */
export function helpTopicNames() {
    return Object.keys(HELP_TOPICS)
}
