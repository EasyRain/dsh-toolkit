# docs/

This directory holds the plugin's on-demand usage material. `docs/TOOLKIT.md` is not injected into any session; the plugin registers it as host skills through `lib/skills.js`, so agents load its instructions only when needed.

| File | Source | Who uses it |
|---|---|---|
| [`TOOLKIT.md`](TOOLKIT.md) | written in this repo, except the `## ast-rules` section (upstream, see below) | split into two host skills: `dsh-toolkit` (main guide) and `dsh-toolkit-ast-rules` (rule guide, topics `workflow` / `rule-object` / `atomic` / `relational` / `composite` / `metavariables` / `full`) |
| [`DOWNLOAD.md`](DOWNLOAD.md) | written in this repo | download-family reference |
| (license texts) | upstream | the MIT license text for `## ast-rules` is consolidated in [`THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md) §1.2 |

## Source and rules for the `## ast-rules` section

- Adapted from the [`ast-grep-mcp`](https://github.com/ast-grep/ast-grep-mcp) rule guide (**MIT**, commit `b69eb5391bd93d46ef3dec07de814c3c39675c8f`).
- **Merged into this file and adapted to English** (it used to be a standalone `ast-grep.mdc`). Changes: ① removed the Cursor YAML frontmatter and adjusted heading levels (`#`/`##` → `###`, `###` → `####`) so it nests under `## ast-rules`; ② restored/kept English wording, with the upstream guide as the authoritative text (code blocks, property names and YAML examples are kept as-is); ③ mapped the upstream MCP tool names to this plugin's tools (`ast_test_rule`, `ast_search`, `ast_dump_tree`, `ast_edit`).
- ⚠️ **Changing a heading in that section requires syncing `HELP_TOPICS` in `lib/ast/help-topics.js`**; `test/help-topics-selftest.mjs` checks every heading.
- To **update the upstream content**: fetch the upstream `ast-grep.mdc` → adapt it per the rules above → replace the `## ast-rules` section → sync `help-topics.js` if headings changed → update `HELP_SOURCE`'s commit and the repo-root `THIRD-PARTY-NOTICES.md`.

[`THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md) at the repo root is the single place for sources, modifications and full license texts.
