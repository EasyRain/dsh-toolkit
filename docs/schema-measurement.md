# Schema resident size: measurement and budget

**Why this document exists**: tool schemas are a resident cost paid in every session and every request. "It looks small" is not a measurement, so the numbers below are checked in and compared against `docs/schema-baseline.json` by `test/toolkit-check-selftest.mjs` and `test/docs-claims-selftest.mjs`.

The practice is borrowed from [T-Auto/dsh-ops](https://github.com/T-Auto/dsh-ops) (`docs/schema-measurement.md` + `scripts/measure-schemas.mjs`).

## Measurement method

- **Metric**: compact UTF-8 bytes of `{name, description, parameters}` — exactly the payload the host advertises for a tool.
- **Resident total = tool schemas + the injected prompt routing section** (rendered by `lib/routing.js`):

  | Component | Bytes | Notes |
  |---|---:|---|
  | Tool schemas (14 tools) | **33,144 B** | family subtotals in `docs/schema-baseline.json` → `families` |
  | Prompt routing section (`routingSection`) | **869 B** (7 lines) | advertises only actually mounted tools plus the registered host skills; disappears when nothing relevant is mounted |
  | **Resident total** | **34,013 B ≈8,504 tok** | the `resident` field in the report |

  `approximateTokens = ceil(bytes / 4)` is a rough guide, not a tokenizer. Almost all model-visible text is now English (ASCII), so bytes/4 is a reasonable approximation for this repository.

**Baseline re-freezes** (each one is a deliberate decision; numbers are re-frozen only after accepting the change):

- **0.15.0 — `status` family becomes optional (off by default); `/toolkit-check` command added**:
  the all-families-on baseline is unchanged at **33,144 B** of tool schemas; the routing section is **869 B** (with
  both skills advertised) and the resident total is **34,013 B**. A default profile (status off) carries **32,662 B**
  of tool schemas plus an **802 B** routing section = **33,464 B resident**, saving **549 B (≈137 tokens)** per request
  versus all-on. The `/toolkit-check` slash command costs no model-tool schema. The measurement now includes the two
  registered skill names in the routing section (previously they were omitted, so the 0.14.0 figure was 114 B low).
- **0.14.0 — `toolkit_help` → `toolkit_check`, docs delivered as host skills, all model-visible text in English**:
  tool schemas 33,766 → **33,144 B (−622 B)**; 14 tools. The `help` family (1,112 B) was replaced by the then-always-on
  `status` family with `toolkit_check` (**482 B**); `ast` 8,822 → **8,846 B (+24 B)** because descriptions now point at the
  `dsh-toolkit-ast-rules` skill; `table` 6,252 → **6,236 B (−16 B)**. The routing section grew 649 → **869 B** when measured
  with both skills included (the initial 0.14.0 measurement omitted the skill line and read 755 B). The on-demand document grew 62,786 → **73,353 B** (English usage guide,
  split into two skills; only the loaded skill is paid at that release).
- **0.13.0 — remove the bash/shell family in favor of host `pwsh`**: tool schemas 36,571 → **33,766 B (−2,805 B)**;
  tools 15 → **14**; `toolkit_help` 1,112 B; on-demand document 75,780 → **62,786 B**.
- Earlier re-freezes (session-family expansion, download/checkpoint tool merges, AST engine swap, etc.) are recorded in
  `CHANGELOG.md`; the baseline JSON always holds the latest accepted numbers.

**Scope boundary (important)**: "tool schema" here counts only `{name, description, parameters}` — **`output.schema` is not included**.
Output schemas describe what a result looks like and are not repeated per session; the three fields above are what is paid every turn.

**On-demand cost is separate**: `docs/TOOLKIT.md` is **73,848 B** (baseline value; `docs/schema-current.json` → `onDemand.bytes` is the latest measurement). It is the content of two host skills, `dsh-toolkit` (main guide) and `dsh-toolkit-ast-rules` (the adapted ast-grep rule guide); an agent pays only for the skill it loads.

**Family subtotals** (same as `docs/schema-baseline.json`):

- `ast` 8,846 B (4 tools)
- `table` 6,236 B (2 tools)
- `session` 5,368 B (4 tools)
- `checkpoint` 3,721 B (1 tool)
- `download` 3,762 B (1 tool)
- `file` 4,729 B (1 tool)
- `status` 482 B (1 tool: `toolkit_check`, optional and off by default)

**Per-tool sizes**:

| Tool | Bytes | Tool | Bytes |
|---|---:|---|---:|
| `ast_edit` | 4,776 | `file` | 4,729 |
| `table_diff` | 4,568 | `download` | 3,762 |
| `checkpoint` | 3,721 | `ast_search` | 2,647 |
| `session_list` | 2,335 | `table_peek` | 1,668 |
| `session_read` | 1,350 | `ast_dump_tree` | 997 |
| `session_export` | 962 | `session_diff` | 721 |
| `toolkit_check` | 482 | `ast_test_rule` | 426 |

The heaviest single tool is `ast_edit` **4,776 B**, followed by `file` **4,729 B** and `table_diff` **4,568 B**.

## How to use it

```console
# Print the report (prefers an installed copy; the source tree misses AST when yaml/@ast-grep/napi are absent)
node scripts/measure-schemas.mjs

# Write the current report (replace <your profile> with your profile name)
node scripts/measure-schemas.mjs --entry "<absolute profile path>/node_modules/dsh-toolkit/lib/index.js" --write docs/schema-current.json

# Re-freeze the baseline only when the growth is a deliberate, accepted decision
node scripts/measure-schemas.mjs --write docs/schema-baseline.json
```

- `docs/schema-baseline.json`: the **frozen baseline**. Update it only when you explicitly accept the change, and explain the reason and delta in the commit / this document.
- `docs/schema-current.json`: the latest measurement, reviewed as a diff.
- `test/toolkit-check-selftest.mjs` section 9 is the **gate**:
  1. total bytes ≤ baseline × **1.05**;
  2. no single tool may exceed baseline × **1.10**;
  3. every tool must map to a known family (otherwise it lands in `other` and the check fails) — new tools must be accounted for.

## Maintenance rules

- Adding a parameter or description: first ask "does this sentence have to be resident?" If not, move it into `docs/TOOLKIT.md`, which is now loaded through the host skills (that is how `table_diff` keeps long explanations out of the resident schema).
- If growth is truly needed: recompute `docs/schema-current.json`, explain in the commit how much it grew and why it is worth it, and only then update the baseline.
- Target for each tool: **≤ 5 KB**. The current largest is `ast_edit` at 4,776 B; if a tool goes beyond the target, consider splitting an action or moving detail into the guide.

## Purpose floor: when to stop cutting

The size gate controls **growth** (total +5%, single +10%), not **shrinkage**. Over-compression is dangerous for a different reason: the model stops knowing what a tool is for, and never calls it. That is guarded by `test/schema-purpose-selftest.mjs`:

1. **The purpose sentence must remain**: each tool registers regexes in `PURPOSE` (for example `table_diff` → `/glossar|locali/i`, `/hash join/`, `/NOT COMPARABLE/i`), and the description must match all of them.
2. **The verb table must be complete**: every value of an `action` enum must appear in the description; an action removed from the prose is an action the model will not think of.
3. **Every parameter needs a description** (the synthesized range hint for an `integer`, such as `(1..N)`, counts — it states a range, not a meaning).
4. **Descriptions have a frozen byte floor** (current value −10%), so a sentence cannot be quietly dropped.
5. **Every new tool must be registered**: the registered tool set must equal the `PURPOSE` key set; adding a tool without stating what it is for fails the test.

Changing a description means updating `PURPOSE` as well. That friction is intentional.

As an **observability** measure (not a gate), `scripts/tool-usage.mjs` scans the most recent sessions in the maintainer's workspace, computes how often each tool is called per thousand provider requests, and compares with `docs/tool-usage-baseline.json`; a drop to zero or a halving raises a warning. The cost of compression shows up only after some time, and this makes it visible.

**Why not switch tools to on-demand discovery?** The plugin already has family switches (unused families register no tools at all), and the documentation is now on demand through host skills. Adding one more "discover then load" round trip for tools would lengthen the routing table and disturb prefix caching. The real lever for resident cost is **the number of tools**, not just description length.
