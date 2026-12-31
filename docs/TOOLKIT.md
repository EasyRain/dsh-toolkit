# dsh-toolkit usage guide

> This document is **not** injected into any session's resident context; it is delivered as the host skill `dsh-toolkit`, which agents load on demand by name with the host `skill` tool. The companion rule guide is the host skill `dsh-toolkit-ast-rules` (the ast-grep rule guide, MIT-attributed).
> Parameter-level details for each tool still live in its own schema (the host injects it automatically); this guide covers only **what a schema cannot hold**: how to choose, how to read the output, and the pitfalls we have hit.

## overview

Six switchable tool families with 13 tools, plus the optional `status` family with `toolkit_check` (14 tools in total; off by default). Which one to use:

| Your question | Use |
|---|---|
| "Where does this word / passage appear?" | host `grep` (ripgrep), or `rg` in the terminal (`pwsh` on Windows) |
| "Where is this **syntactic structure**, and I want to rewrite by structure" | `ast_search` (read-only) / `ast_edit` (rewrite; requires preview→apply) |
| "What was decided in that earlier session / how do two sessions differ" | `session_read` (with `pattern`) / `session_diff` |
| "What differs between two tables / two packages / two exports" (glossaries, localization, config, CSV/SQLite) | `table_diff` (run `table_peek` first to see how it was parsed) |
| "Save a copy before editing, roll back if it breaks" | `checkpoint action:"create"` → `checkpoint action:"diff"` → `checkpoint action:"restore"` |
| "The file may be GBK/GB18030, I need several ranges at once, or I need CAS writes" | `file` (read / write / edit / copy / move / remove / mkdir / stat) |
| "Which families are enabled right now / is the plugin healthy" | run the `/toolkit-check` slash command, or enable the `status` family and call `toolkit_check` |

General principle: **look first with read-only tools, then touch write tools**; write tools always preview first.

The six tool families are `ast`, `table`, `session`, `checkpoint`, `download` and `file`. The optional `status` family adds `toolkit_check`; it is off by default, so the model only pays for that schema when you turn it on in the settings card. The `/toolkit-check` slash command is always available and prints the same status report (each family's enabled/registered state, errors, slash commands, skills and dependency probes) for the user. The plugin no longer ships a bash/shell family — the host provides `pwsh` for shell commands.

## batch-edit limits

- **`ast_edit` file budget is 200; `file replace` is limited to 1000 files per call.** During collection, known binary extensions are **skipped by extension** (`.class/.jar/.png/.zip/.exe/...`); they **do not count against the file budget**, and the number skipped is written into the result. A file named explicitly in `paths` is not filtered out.
- **When `ast_edit` collection hits the limit**: the preview marks "scan sample incomplete", and apply **no longer** hard-rejects on coverage (it only warns), because "how many places are still unedited" is not trustworthy on an incomplete sample.
- **Shape of `literal`**: strict literal matching by default. When a rule has 0 hits and its pattern contains `/` or `\`, the tool reports the **escape variants** (`\x` / `x` / `\\x`) and the first position.
- **`variants: true`** (per-rule switch, off by default): a single rule **also matches all three escape forms**, and `out` uses the **same separator style** (`/` form replaced with `/`, `\\` form with `\\`). The preview states "this rule also replaced N escape variants" and lists each one — this rewrites spellings you did not name individually, which is usually what a rename wants; if you only want one form changed, leave it off.
- **Residual line numbers** come from the **rewritten** text (that is the real residue); if the residue is in a skipped file (e.g. UTF-16), only the count is reported, with the reason.
- **Encoding**: `file replace` supports UTF-8/UTF-16/GB18030 and more; `ast_edit` only writes back UTF-8 and **reports the encoding and skips** anything else.

## sandbox and writes (cross-family)

Each family's write operations go through the plugin's own `node:fs`, which the host fence does not see, so `lib/guard.js` fills the gap:

- Same rules as the host's `writableRoots(policy)`: `read-only` rejects every write; `workspace-write` allows only `workspaceRoot`, `additionalWritableRoots`, `/tmp`, and `os.tmpdir()`; `danger-full-access` does not block; **if the policy service is unavailable, writes are allowed** (the host is the backstop).
- Coverage: `file` (write/edit/copy/move/remove/mkdir, and `replace` when it actually writes, judged against the **specific collected files**, so globs cannot bypass it either), `ast_edit` (just before apply writes; preview is unrestricted), `checkpoint`'s `restore` action (an explicit `cwd` is checked **before** the snapshot is touched), `download` (`to` in start).
- Rejection result: throws `FS_SANDBOX_DENIED`, with `[sandbox: file access denied under <mode> mode]` and the target path in the message; **no side effects occur**.
- Target normalization uses "realpath of parent directory + file name": a new file will not be misjudged as "not inside a writable root" because of an 8.3 short-name (`EASYRA~1`) vs. long-name difference.

## file

`file` — one tool, ten actions: `read` / `stat` / **`diff`** / `write` / `edit` / `replace` / `copy` / `move` / `remove` / `mkdir` (with no `action` it behaves as `read`).

- **read**: multiple files (`path` / `paths`, up to 20) + multiple ranges per file (`ranges: ["1-40","120"]`, 1-based, inclusive). Line breaks are split with editor semantics: **CRLF / LF / lone CR all count as line breaks** (a CR-only file is not shown as one line).
  **Encoding**: **BOM → strict UTF-8 → several candidates (GB18030 / Big5 / Shift_JIS / EUC-KR / EUC-JP), scored by "common-character ratio + script match" to pick the most plausible**, and the rationale is reported. Why several candidates: GB18030's byte space covers almost every two-byte combination; trying it alone would decode Big5 Traditional Chinese content as plausible Japanese kana with `replacements=0` (a silent error). When the margin is too small, or even the best candidate does not read sensibly, the result **explicitly flags ambiguity** and lists the candidates; in that case pass `encoding` explicitly (`big5` / `shift_jis` / `euc-kr` / `euc-jp` / `gb18030` / `utf8` / `utf16le` / `utf16be` / `windows-1251` / `iso-8859-1`; single-byte encodings can only be selected explicitly). If none of them decode, it falls back to lossy display and reports "N U+FFFD characters".
  **Readable but not writable back as-is**: Node has no encoder except UTF-8 / UTF-16, so `edit` / `replace` always refuse such files (convert to UTF-8 first; never silently change the encoding). Binary files (NUL in the first 8 KB) get a **hex preview** instead of garbled text. OOXML text is extracted directly: `.docx` by paragraph, `.xlsx` by sheet/row (`A1=value`), `.pptx` by slide (`<a:t>`); `encoding` comes back as `docx`/`xlsx`/`pptx` respectively, and `ranges` apply to the extracted lines; **no full rendering** in any case (styles, merged cells, images and formula evaluation are not handled; limits are 5 sheets / 500 rows / 100 slides). `.pdf` is explicitly rejected and points to the `office` skill.
- **Read result (follows ops' continuation protocol, proven in practice)**: every read returns **`revision`** (whole-file sha256, usable directly as the CAS token for `edit` without re-reading); the last line is a continuation hint `[revision=…; more lines; nextOffset=41]` or `[revision=…; end of file; complete=true]`; **`truncatedInLine`** means "some line was too long and was cut at 2000 characters" (not "the file was not fully read", and it produces no `nextOffset`).
- **Compact format**: multiple files in the same parent directory share one `[Base: "D:\dir"]` line, and the block header is `=== FILE: "a.txt" (Lines 1-40 of 200) ===`; line numbers are `N| ` (no padding), and the body is **reversibly escaped** (`\` → `\\`, tab → `\t`, control characters → `\uXXXX`) — this prevents file content from forging extra line numbers / headers.
- **Total budget**: 1 MB per file by default, **2 MB per call in total** (shared across files; once exhausted, remaining files report "budget exhausted, read in batches").
- **diff**: `path` + `content` (the complete content about to be written) ⇒ **read-only preview**: trims common prefix/suffix by line and outputs **a single replacement hunk** (not a minimal diff); carries old/new sha256 and line counts, with `offset`/`limit`/`context` paging (default 100 lines / 3 lines of context); **never writes to disk**. Three limits (added after audit): binary files are **rejected** (use `read`'s hex preview to inspect content); old files over **8 MB** are not diffed whole-file; **non-UTF-8 files get an explicit warning "write only writes UTF-8, writing will re-encode the whole file"**; EOL differences are described concretely as "file X → write Y". Not the same thing as `table_diff` (key-based comparison of two tables) or `ast_edit`'s staged preview.
- **write**: writes the whole file as UTF-8 (`bom:true` adds a BOM); **atomic write** (temp file in the same directory + rename).
- **schema contract (strict provider)**: `required` must be a **string array** at every level; `toJsonSchema` recursively hoists boolean `required: true` in property objects up to the owning object and removes it, never leaking it to the provider (otherwise relays/new-api return `Invalid schema for function 'file': true is not of type "array"`, and the whole session ends up INVALID_REQUEST).
- **edit**: a list of `{oldText,newText}`, **each must match uniquely and they must not overlap**, otherwise the whole request fails (no partial apply); **EOL-agnostic matching**: file and `oldText` are first normalized to LF (CRLF / lone CR both count as line breaks), and after matching `newText` is written back using the file's dominant EOL; written back in the original encoding, preserving BOM. **GB18030 cannot be encoded ⇒ explicit refusal** (convert to UTF-8 first; don't silently change the encoding). `dryRun` only applies to `replace`/`remove`; `edit`/`write` with `dryRun:true` are **explicitly rejected** (they used to write silently) — for a preview use `action:"diff"`.
- **replace**: `pattern` (**literal** text, not a regex) + `replacement`, batch replacement over `path` / `paths` (file / directory / glob); **preview only by default** (`dryRun:true`, reports how many hits per file and on which lines); actually writing requires `dryRun:false`. Binaries are skipped (UTF-16 is recognized by BOM and is not skipped by mistake); a GB18030 file with a hit is refused (convert to UTF-8 first); at most 1000 files are scanned per call. **Line numbers treat CRLF / CR / LF all as line breaks**; if a multi-line `pattern` fails to match in a CRLF file, the tool suggests `edit` instead (which matches EOL-agnostically).
- **CAS**: pass the sha256 from the previous result as `expectedRevision`, or `"absent"` for "create only" ⇒ prevents "read stale content then overwrite". On conflict the result carries the **current** revision; re-read and retry accordingly.
- **copy / move**: `to` uses the same base as `path`; no overwrite by default (`overwrite:true` to overwrite); a cross-volume move that fails degrades to "copy + delete source" and says so in the result.
- **remove**: **preview only** by default (`dryRun`); real deletion requires `confirm:true`, and directories also need `recursive:true`; drive roots / home directory are rejected outright.
- **mkdir / stat**: recursive directory creation; stat gives size / mtime / revision.
- **Failure results carry `effectState`** (following ops' error model): `none` = nothing took effect, safe to retry; `applied` = partially applied (e.g. copy succeeded but deleting the source failed); `unknown` = possibly half-written (copy/delete failed midway), **verify before retrying**, don't blindly replay.
- **Division of labour with the host's `read`/`write`**: if the encoding is uncertain, you need several ranges/files in one call, or you need CAS or atomic writes ⇒ use this tool; for a quick read of a single plain UTF-8 file, the host's `read` is fine.

## table-diff

**Core guarantee**: hash join `O(N+M)`, never nested iteration — even 370k × 140k keys takes milliseconds. **Don't** write a Python loop to compare two tables.

Supported inputs (auto-detected by extension, or force with `format`):
`lua` / `json` / `jsonl` / `csv` / `tsv` / `po` / `properties` (`.env`/`.ini`) / `yaml` / `toml` / `zip` (`.jar`) / `mappings` (obfuscation mappings, see below) / `sqlite`.

- **`.jar` / `.zip`** (built for comparing MC mod versions): pass the jar path directly ⇒ you get **entry-list** records (`path` / `size` / `compressed` / `crc32` / `method`); diffing two versions shows which entries were added/removed/changed. Writing `mod.jar#entry:META-INF/mods.toml` parses **a single entry as text** (format auto-selected from the entry extension, so language files, recipes and `mods.toml` inside a jar can all be compared directly).
- **`mappings`**: obfuscation mapping files, answering "which symbols did this version rename" during version bumps. All four real formats are recognized (**sniffed by content**, so a `.txt` like `client-<ver>-mappings.txt` is auto-detected too):
  - **Mojang / ProGuard** (`client-*-mappings.txt`): `com.mojang.blaze3d.Blaze3D -> eza:` plus indented member lines; **left = readable name, right = obfuscated name**; method keys carry `(params):returnType` (real mappings contain bridge methods with the **same name and parameters, differing only in return type**; without the return type they would overwrite each other — 100+ duplicate keys observed in practice).
  - **TSRG2** (NeoForm `joined.tsrg` / MCP `mcp_config-*-mappings.txt`): header `tsrg2 obf srg id`; the purely numeric `id` column is **automatically skipped** in favor of `srg` (otherwise you would pick up meaningless values like `252363`). **Left = obfuscated name, right = readable name**.
  - **Classic SRG** (`CL:`/`FD:`/`MD:`) and **Tiny/Yarn** (v1 `CLASS/FIELD/METHOD`, v2 `tiny\t2\t0\t…` header, where the first column of a member line is the descriptor).
  - Records carry `kind` (class/field/method) ⇒ use `filter` to compare just one kind, e.g. methods only: `table_diff … filter="^method"` (use `table_peek` to see what the keys look like).
  - Measured: Mojang official mappings `1.20.1` vs `1.21.1` (104,048 vs 119,607 entries) gave added/removed/changed in one diff on a real host; parsing the 9.6 MB file took about 100 ms (sample measured on the author's machine; timings vary by machine).
- **Large packages are read in tiers by size**: jars ≤ 64 MB are read whole (fastest); larger jars **read only the last 64 KB plus the central-directory section** (a 19 MB package measured with only 301 KB of central directory read), never touching entry contents ⇒ GB-scale packages don't eat memory; fetching a single entry likewise reads only its own byte range. There is also a **64 MB per-entry decompression cap** (zip-bomb protection) and a **256 MB central-directory cap**.
- Binary entries such as `.class` and images **are explicitly rejected** with a hint to decompile first — they are never forced into text parsing. For class structure use a decompiler or a dedicated API-diff script (this plugin does not do `.class` semantic comparison).
- **`toml`**: `mods.toml` / `neoforge.mods.toml` and friends. Covers `[table]` / `[[array of tables]]` (indexed as `deps.x.0.modId`), dotted keys, `"""multiline"""`, arrays, inline tables and comments; unsupported syntax is named in the output rather than silently swallowed.

### Showing only entries where both sides agree (`only=same`)
Glossary/localization workflows most often ask "**which are not translated yet**" (= identical values on both sides) — use `table_diff {a, b, only: "same"}`, which outputs an `= key = value` section; `added/removed/changed` counts are still the real totals (`only` only affects **which section is displayed**).

### The three easiest traps
1. **Relative paths and glob bases = the calling session's workspace** (not the process cwd). If the result says `files=0`, first look at the "resolved absolute path / glob base / calling session workspace" printed in the `⚠⚠` header at the top — nine times out of ten the base or the path is wrong.
2. **A 0 result must never be read as "no differences"**: when one side has 0 files or 0 records, the **first line** of the output is `⚠⚠ …` and the bottom says `cannot compare: … (NOT "no differences")`. Seeing `⚠⚠` means fix the input first; don't draw a conclusion.
3. **A glob merges matched files into one key space** and echoes `merged N files → M keys (K duplicate keys, later ones overwrite earlier ones)`. If K is large, your key projection is wrong (e.g. it should be `id+locale`).

### Key and value projection
- `keyField` / `valueField`: dotted paths; `+` combines several fields (`id+locale`, `items[0]`). Omit `valueField` ⇒ **whole-row field-by-field comparison** (records mode).
- Auto-detection: key candidates `key/id/name/term/msgid/source/label/title` (+ `__luaKey`); value candidates `value/text/msgstr/translation/target/trans/title/content/description`. If nothing is detected, add `keyHints` / `valueHints` to put the right ones first.
- In records mode, if a record has only one "value field" left after removing the key field(s), it is automatically **collapsed to a scalar** (and compared in values mode) — this is what gives `{key,value}`-shaped tables clean output.
- `only=added|removed|changed` **only affects which section is displayed**; the three counts **are always the real totals** (so with `only=changed` you still see how many were added/removed).

### Cross-namespace comparison (mapA/mapB)
When the two sides use different key names (glossary vs localization table), use mapping tables:
```
table_diff a=<glossary> b=<loc table> mapA=<mapping csv/properties>
  mapAFrom=term mapATo=key  mapMode=all
```
- `mapMode`: `first`/`last` (default, take the first/last row)/`all` (expand one key into several targets and compare each).
- **Always check the echoed hit rate**: `parsed N rows → M mapping keys (K multi-row keys), hit H/T (P%)`. A hit count of 0 or <5% triggers a warning — the result then "looks normal" but is meaningless (we wasted two rounds on exactly that).

### SQLite
- `path#table` selects the table; without `#table` it **lists each table in the database (name/rows/columns) and automatically picks the one with the most rows** (if there are more than 25 tables, only the first 25 are listed).
- `query` accepts custom SQL; very large results go through the ATTACH + FULL OUTER JOIN path.

### Value normalization (`normalize`) — the only way to compare "is the translation keeping up"
- **The problem**: in translation/localization, the text on the two sides **is supposed to differ**; comparing raw text gives `changed=100%` and tells you nothing.
- **Usage**: `table_diff a=<same file> b=<same file> valueFieldA=en valueFieldB=zh-cn normalize=skeleton`
  - **`a` and `b` may be the same file** — with `valueFieldA/B` this becomes "one localization table compared column by column" (the most common setup).
  - `normalize`: `raw` (default, unchanged behaviour) / `numbers` (numeric values only) / `placeholders` (only the name inside `{name}`) / `skeleton` (placeholders + numbers + segment count + bullet count) / `tokens` (tokens).
  - **Set-based by default** (word-order differences are noise, not differences), but **duplicates are preserved** — a real signal like "the English table is one numeric row short" is still visible; add `ordered: true` for positional sensitivity.
  - **Markup vs placeholders** is a single rule: `{#...}` (e.g. `{#color(255, 35, 5)}` / `{#reset()}`) is **rich-text markup and ignored entirely**; `{name}` / `{name:...}` are placeholders, where only the name counts. So numbers inside color codes never become "numeric differences".
  - The output echoes `compared after normalization with normalize=…` (otherwise it would be misread as "the originals are identical"); `table_peek` can preview the same mode.
- **Measured effect** (sample measured on the author's machine: a localization mod with 15 module files / 2101 records, en vs zh-cn; numbers differ by project or machine): raw `changed=836` → skeleton `changed=267` (**down 68%**), numbers-only `changed=6`; the "word order only" samples named in the proposal disappeared, while two **real stale translations** were still caught.

### Comparing several columns in one call (`valueFields`)
- `valueFields: ["en:zh-cn","en:ru","en:zh-tw"]` (a comma-separated string is also accepted) ⇒ one call emits several result sections, each headed `1/3 en → zh-cn`.
- Each entry has the form `A:B` (omitting `:` means the same field on both sides); it **cannot be combined** with `valueField`/`valueFieldA`/`valueFieldB` (they would overwrite each other, so it errors out).

### Lua: reading modular layouts and `table=`
- Localization/config mods commonly use the "**first a local big literal table, then a loop that assembles an array and returns it**" pattern:
  ```lua
  local data = { ["loc_key"] = { en = …, ["zh-cn"] = … } }
  for k, v in pairs(data) do table.insert(out, …) end
  return out                       -- ← not a literal table
  ```
- When the top-level `return` is not a literal table, the reader **falls back to the largest literal table in the file** (sorted by top-level key count, `local` preferred), and the `note` says which table was chosen and what other candidates exist; **`table="<name>"`** selects one explicitly.
- **When no data table can be read, it errors out** (it used to silently return a single `__expr` record — looking like "this file has only one entry", which blocked a whole class of tasks). Two criteria: ① there is no candidate at all; ② every record of the chosen table has **only runtime-expression fields** (`__expr`/`__fn`). The error states the reason and points to the `table=` / `format=` escape hatches (listing candidate names and key counts when candidates exist).
- **A data table written after helper functions is still read** (fixed): top-level functions like `local function load(x) … return {} … end` are **skipped as a whole**, and a `local data = {…}` after the function parses as usual ("a few helpers first, then the data table" is a common shape; the early implementation walked into the function body, got cut short by the `return {}` inside it, and **could not read the table at all**). `table=` can likewise hit a table that comes after functions.
- Both `en = …` and `["zh-tw"] = …` key styles are supported; **a missing language is simply missing** (no empty-string padding). No Lua is executed (`get_mod` / `io_dofile` / `pairs` are never evaluated) ⇒ tables assembled only at runtime cannot be read statically, and that is reported as an error instead of pretending to have read them.
- **Literal arguments of function calls count as text** (measured, important): `CNumb("0","n_0_rgb")` yields `0`, `CKWord("Bleed","bleed_key")` yields `Bleed`, `loc_text("hello")` yields `hello`. Rule: **keep the first literal** (it is usually the content, sometimes a single word), **drop "key-looking" arguments** (plain identifiers/underscores such as `n_0_rgb`) and empty strings. Previously the arguments were dropped wholesale ⇒ extracted text became `"…||"`, `normalize=numbers` **systematically under-reported**, and real differences were judged same.
- A single-line inline `text:return { ["k"]={…} }` is also sniffed as `lua` (it used to require `{` on its own line and was misdetected as properties).

### Glob pitfalls (`**/` and "silently missing files")
- **`**/` matches zero directory levels**: `Main_Modules/**/*.lua` includes both `Main_Modules/*.lua` and `Main_Modules/TALENTS/*.lua` (fix: `**/` used to be translated to `.*/`, and that slash required at least one level ⇒ **silently dropping an entire level of files**).
- **With a glob, the number of files resolved is always echoed**: a match of just 1 file gets an explicit "make sure it's not too narrow" hint.
- **A single unreadable file inside a glob does not abort the whole run**: it is skipped and **named** in a `⚠⚠`; an explicitly named single file that is unreadable still hard-fails as before — you asked for it.

### Other
- `filter` (key-name regex), `ci`/`trim` (key normalization in values mode), `limit` (per-section display limit, default 50).
- Encoding: **BOM is stripped automatically**; when non-UTF-8 is detected (GBK etc., decoding into many `U+FFFD`), you are told to transcode first, otherwise keys/values carry garbled text.
- Text sources >300 MB are refused (split them / filter with a glob / go through SQLite); a directory as a source is rejected with a hint to use a glob.

## checkpoint

**Storage**: `~/.dsh/checkpoints/dsh-toolkit/` (**global**, one shared index across workspaces).

### Key semantics
- `checkpoint action:"create"`: records the workspace manifest + session logs + config files. **Exclusion mechanisms**: the `exclude` parameter (bare name = matching segment at any level, containing `/` = path prefix, `*.log` globs supported) + a `.dsh-checkpoint-ignore` at the workspace root (one pattern per line, `#` comments).
  A workspace with big reference material (datasets, dependency caches, asset files, etc.) **must configure this** (author's sample: without exclusions a snapshot was about 200 MB; excluding those few big directories left only a few MB; actual size depends on your workspace).
  - **`estimate: true`**: **walks once and reports only** `files / total / copiable / hash-only / elapsed`, **writing no snapshot at all** — estimate first on multi-GB workspaces before deciding (author's sample: a ~15k-file workspace estimated at 15,060 files / 115 MB, of which 8,219 could only be hash-recorded; varies by machine).
  - **`presetExclude: true`** (new, off by default): appends a preset exclusion list (`build` / `.gradle*` / `node_modules` / `.git` / `run` / `*.log` / `*.jar` / `*.tmp`). Note that `node_modules`/`.git`/`.cache`/`dist`/`build`/`out`/`.next`/`__pycache__` and similar are **always excluded anyway**.
- **The comparison tree for `checkpoint action:"diff"` / `checkpoint action:"restore"` defaults to the workspace recorded in the snapshot** (`rec.cwd`), not "this session's workspace":
  - A snapshot taken in a subdirectory, diffed from elsewhere, is compared **against the recorded workspace** (so the numbers are right);
  - If this session's workspace differs from the recorded one, the output **leads with both paths** (so the numbers are not misread as "differences in the current workspace"); to compare against the current workspace, pass `cwd` explicitly.
- **Large files are not copied**: files over `maxCopyBytes` (default 1 MB) or beyond `maxCopyTotal` (default 50 MB) are **recorded only as size/mtime/hash** (`stored:false`).
  - diff remains **accurate** (it uses hashes); but `restore` reports them as `not-stored (hash only)` and **skips** them, i.e. "cannot be rolled back".
  - Degradation/truncation **always raises a warning** (`hashOnly: N over the per-file limit …` / `copy budget exhausted: N files degraded` / `manifest truncated by the file-count limit` / `manifest is empty`).
- `checkpoint action:"restore"`: **preview only by default**; writing requires `confirm: true`; `files` restricts the rollback to specific paths.
- `pruneExtra`: deletes files "present in the target directory but absent from the snapshot" — **cross-workspace (target ≠ the snapshot's recorded workspace) is rejected outright** (that would delete someone else's tree). Fine within the same workspace.
- **Ambiguous id prefixes error out and list the candidates** (it never guesses), so a short prefix may fail; give a longer one.
- diff/restore **warn across workspaces** (echoing both paths); `checkpoint action:"diff" other:"<second snapshot>"` also warns when the two snapshots come from different workspaces (the comparison is by relative path).
- `checkpoint action:"prune" {keep: N}` keeps N by time; `{drop:[...]}` deletes specific ones; **note that keep/drop are global** (they act on snapshots of all workspaces).
- `checkpoint action:"list"` shows `ws X MB / copied Y MB` per row, so you can see at a glance which snapshot takes up space.

### Automatic pre-images (journal)
- The host automatically saves the original text into the journal **before** write operations such as `write`/`edit`/`ast_edit` (files >20 MB are skipped; at most 200 entries are kept).
- Pre-images are bucketed per session; `checkpoint action:"journal"` / `checkpoint action:"journal_restore"` **query across all buckets by default** (an explicit `sessionKey` restricts it), and `[bucket]` in the list marks the source.
- Single-file rollback: `checkpoint action:"journal_restore" {path, confirm:true}` (preview first).

### Commands
`/checkpoint [note <text> | list | diff <a> <b>]`, `/rewind [preview] <id|latest> [confirm]`.
Commands lack the session context of tools, so the workspace cwd is inferred from the "latest session" (falls back to the process directory if unavailable).

## download

**A zero-dependency multi-threaded downloader** (the tool surface is narrowed to **one** `download`, with `action` selecting `start` / `probe` / `status` / `cancel`).

- **Probe before downloading**: `download {url, probe:true}` follows redirects and reports **final URL / Range support / total size / per-connection throughput / which proxy was used**, and gives a verdict — **multiple connections only help when "a single connection is throttled"** (some proxies throttle per connection, the classic case; on CDNs, extra threads are often slightly slower).
- **Download**: `download {url, to?, threads?, resume?, overwrite?, proxy?, headers?, cookie?, referer?, sha256?, mode?}`
  - **Proxy semantics**: `auto` (default) = **follow the system proxy** — if the proxy runs in PAC/rule mode, what goes direct and what goes through the proxy **is decided by the proxy itself** (a local proxy app's rule table beats a hand-written list); in global mode everything goes through the proxy. To bypass the proxy for one download (you already know the address is directly reachable), set `proxy:'direct'` **explicitly**; the `NO_PROXY` environment variable also applies.
  - **Thread count auto by default**: omit `threads` ⇒ decided by **size tier × measured per-connection gain** — tiers are the **progressive values `1 / 2 / 4 / 8 / 16`** (`<1 MB→1`, `<8 MB→2`, `<64 MB→4`, `<512 MB→8`, `≥512 MB→16`); if probing shows a multi-connection gain of `<1.8×` (the bottleneck is not per-connection throttling) it is **halved**; on **slow links** (multi-connection helps, but each connection is <1 MB/s — e.g. GitHub through a proxy) it is multiplied by 4 again (author's sample: a 20 MB file went from 3.8 MB/s on 4 connections to 7.7 MB/s on 16; speeds vary with the network); finally it is capped by "the number of chunks actually split". **Auto caps at 16** (32 easily annoys servers); **give a number for manual control** (`1` = single stream; manual can go up to 32).
    Both the result and `probe` state the rationale: `threads=auto→8 (size tier 8 + probe shows multi-connection helps (total ≈ 4.1× single connection))`.
  - **Tail acceleration** (on by default; disable with `tailBoost:false`): the classic multi-threaded download problem is "the last chunk is especially slow" — after the other connections finish, the remaining ones stay stuck on their old "equal bandwidth share" and never recover (AB Download Manager has this too; users work around it by pausing and resuming).
    This tool **does that automatically**: when a chunk's rate falls below "the best rate seen in this job" (baseline prefers the probed median per-connection rate) for 2 consecutive samples ⇒
    **disconnect and reconnect** (a new connection gets a fresh bandwidth share); if there are idle connections at that moment, the remaining range is split in half and handed back to the queue.
    Measured: reproducing the scenario gave **13.9 s → 7.2 s** (1.9× faster), with `tail reconnect: …` visible in the log.
  - **Chunking has hard lower bounds** (users asked that "the leftover small chunks must not keep splitting"): a split requires both halves ≥ `max(512 KB, minSplitSize)`; a chunk splits at most 2 times, and the whole package at most 2048 chunks; tiny chunks are **merged into a neighbour**, and before writing to disk there is a **coverage check** (a hole or an unfinished chunk ⇒ error and keep the `.part`; never a "silent success").
  - **Sites without resume support**: range requests are ignored (a full 200 is returned) ⇒ **automatically fall back to a single stream** (clear and re-download, with an explanation), so you don't have to download the whole file again by hand; when probing already shows `Range support: no`, it goes single-stream directly.
  - **Sites that limit connections** ("concurrency allowed, but only N at a time" — e.g. 16 requested, only 4 pass): rejected (403/429/503) ⇒ **automatically lower concurrency and put the chunk back in the queue**, **never fail the whole download over this**; `Retry-After` is respected; the **measured host limit is remembered**, and the next run against the same host starts at that limit (no longer getting rejected); during a download it probes upward conservatively (no recent rejections + consecutive successes, at most 3 times) to find the true limit.
  - Writes to **`<session workspace>/downloads/`** by default (file name taken from the URL); **an existing name is refused by default** (`overwrite:true` to overwrite; a `.part` left by a previous run is **resumed**);
  - **Mode**: `mode:'auto'` (default) runs in the foreground and returns the result directly for ≤ 32 MB, and **switches to the background automatically** for larger files, returning a job id; `foreground` / `background` can also be forced;
  - **Resume**: data in `<to>.part`, progress in `<to>.part.manifest.json` (start/end/done per chunk); before resuming it compares `finalUrl/total/etag/last-modified`, and **restarts if the remote changed**;
  - **Dynamic split of slow chunks**: when a chunk stays below `lowestSpeedLimit` (default 8 KB/s) ⇒ its remaining range is split and the second half is thrown back into the queue for other connections ⇒ **a stuck connection no longer holds up the whole file**;
  - **Finish**: only after the length check + **unconditional self-computed sha256** (compared if `sha256` was given; mismatch deletes the `.part`) pass is the file atomically renamed — no half-finished file ever appears at the target path;
  - **Proxy**: `proxy:'auto'` (default) = **use a proxy if one is detected, otherwise connect directly** (on Windows it reads registry entries and PAC; on other platforms environment variables; plus common local ports as a fallback; if you use a local proxy app, turn on its "system proxy" switch); you can also give the proxy you are using explicitly, e.g. `http://127.0.0.1:7890` (7890 is a common mixed port, not guaranteed) or `socks5h://user:pass@127.0.0.1:7891` (SOCKS5 remote resolution + auth); `proxy:'direct'` forces a direct connection. **An unreachable proxy is a clear error; it never silently goes direct**;
  - **Headers**: `headers:["K: V", …]` / `cookie` / `referer` (many CDNs return 403 without the right UA/Referer/Cookie).
- **Progress**: `download action:"status" {id?|to?}` — speed/done/remaining/chunks/splits/proxy, and it recognizes "**the worker process is gone but the `.part` is still there**" ⇒ reports `interrupted` with a hint that it can be resumed.
- **Cancel**: `download action:"cancel" {id|to, deletePart?}` — writes a cancel flag so the worker stops gracefully (`.part` + manifest are **kept by default** so it can be resumed; only `deletePart:true` deletes them).
- **Servers without Range support**: clearly reported and **falls back to a single stream**; it never pretends to be multi-threaded.
- Design sources (aria2's semantics, AB Download Manager's engine structure — borrowed, not copied) and the "battle-tested failure-mode list" live in `docs/DOWNLOAD.md`.

## session

Reading history from multi-frame zstd session logs (**use these whenever you need to parse session logs; don't write ad-hoc scripts again**).

- `session_list`: lists sessions from **all** workspaces by default (each row carries a slug); `cwd=` restricts to one workspace.
  - **Predicate filters**: `where:{empty, noTitle, olderThanDays, minBytes, maxBytes, integrity}` (all optional, ANDed). `empty` = no user/assistant messages and ≤6 events; `integrity` takes `ok | torn | unreadable`.
  - **Heavy columns on demand**: only pointing `fields:[...]` at `events/turns/messages/title/integrity/lastUserAt` decodes logs (one pass; results cached by **path+size+mtime** in `$DSH_HOME/dsh-toolkit/session-index.json`). Measured: a whole store of 129 sessions / 321 MB first scan **12.7 s** (slowest single 3.6 s); a cache hit only stats (**0.8 ms**) ⇒ **don't** make heavy columns your default listing.
  - `sort: mtime|bytes|events` (`events` requires the heavy columns), `offset` for paging.
  - ⚠️ **`integrity` only reports "torn frames" (`torn`) and "undecodable events" (`unreadable`), not `seq` gaps** — real data disproved that criterion: subagent sessions take seq from the **parent session counter**; logs older than v4 used the **host-global** sequence (one measured session with 169k events had seq jump to **2,494,494**, yet decoded completely and `session_read` worked normally); fork/seed sessions replay parent events into the prefix with their original seq. Reporting on "number of gaps" would produce millions of false positives, so `integrity:"gaps"` is **rejected with guidance**.
- `session_read` (with `pattern` = regex filter on events; without = the last `tail` events) / `_diff` / `_export`: `session` may be an id, an id prefix, or `last`.
  - **Cross-session search**: `scope:"workspace"|"all"` (default `"session"`) — grouped by session, prints "showing N / M total", bounded by both `limit` (total hits) and `maxHitsPerSession` (default 5) + a **10 s time budget**; if it stops early, the reason is always stated. Measured: this workspace's 3 sessions / 77k events in **2.9 s**; full-store first scan 12.7 s ⇒ use `scope:"workspace"` first or narrow `pattern`.
  - **`last` means "the newest session in the caller's workspace"** (not the global newest). The first output line states the basis and the contrast in brackets: `[last resolved by caller workspace: <cwd>; global newest is <id>@<slug>]`; if this session happens to be the global newest, it **explicitly says "this example cannot distinguish the scopes"** — don't cite it as verification.
  - An explicit id is **not restricted by cwd** (can read across workspaces); an explicit `cwd` overrides the default.
- **Torn frames are surfaced**: `⚠ N frames failed to decode (content may be incomplete)` — seeing it means don't treat the result as a complete log.
- `session_diff` is **hash-aligned** (not LCS), still sub-second with 100k+ events; `maxItems` controls the number of displayed rows per section.
- `session_list {kind:"subagents"}` (merged in; formerly session_catalog): **the subagent/catalog registration table** — lists, in one call, the subagents a session spawned: `childId` / `mode` (`one-shot`/`continuable`) / `label` / creation time / registration count / **whether the subagent session directory is still there** / size / **whether gc-backup has a copy**, ending with a "N completely lost" summary and a ghost-row warning.
  - Real data makes the problem obvious at a glance: for one parent session, all 17 children were gone ⇒ 11 could be rescued from `~/.dsh/subagent-gc-backup`, **6 were completely lost** (that's where the "ghost subagent rows" in the App come from).
  - It is the **first step** of the triage workflow and replaces writing a decode script per session; the old scripts hit two pitfalls it avoids: parsing catalog events as a **snapshot array** (the real shape is **one child per event**), and hard-coding the workspace slug.
  - ⚠️ **Read-only**. If you really need to modify session logs, read rule #1 first (breaking `seq` ⇒ the session can never open again).
- `session_export` writes `.jsonl` (one event per line) or `.md` (readable digest); the target directory must already exist.

## ast

- Read-only: `ast_search`, `ast_dump_tree`, `ast_test_rule` (YAML rules). For complex rules, first load the **`dsh-toolkit-ast-rules`** host skill — the ast-grep rule guide (MIT-attributed), covering `workflow/rule-object/atomic/relational/composite/metavariables/full` (load it by name with the host `skill` tool).
  - `ast_search` has two modes:
    - **Inline**: `source` + `language` + `pattern` (parses only the text you give it);
    - **Files**: `paths: ["src/**/*.java", "lib/"]` — **language is detected from the extension** (override with `language`), results are `file` + 1-based line/column + snippet, answering "**where is this structure**" (scan limit 500 files; exceeding it sets `limitReached`). The two modes are mutually exclusive (giving both is an error).
    - **On 0 hits the render adds "common causes"** (pattern is not a complete node / wrong language / a path was passed as `source` / the rule guide should have been loaded first), so you don't waste a round.
  - Input limits (inline source 2M characters, matches ≤200, single text ≤20k characters, tree nodes ≤5000, rule YAML ≤200KB).
  - **Dependency directories are not searched by default, but that is stated explicitly**: `node_modules` is skipped by default (dependency directories are mostly noise), and the output says "skipped N node_modules directories". To search it too, add `include_vendored:true`; **or put that node_modules path directly in `paths`** (an explicit path is automatically allowed). Note that `vendor/` and `dist/` are **not** excluded by default — Go/PHP `vendor/` is source; exclude them via the workspace-root `.gitignore` (the walker reads it) or an explicit glob.
  - **Skipped files have a total count**: `skipped` lists only the first 10 details, `skippedCount` gives **the total** ("skipped 300" and "skipped 10" must not look the same); when the difference exceeds the detail count, the output adds "N more files were skipped". Common reasons: unsupported extension, file over the size limit, unreadable.
  - **`ast_search` is the entry point for read-only inspection** (`action`-driven, default `grep`): `action:"grep"` = the structured search above; **`action:"diff"` = a look before a whole-file replacement** (writes nothing, stages nothing): give `paths` (**exactly one file**) + `content` (what you want to write), and it returns a `[path] +N −M lines rev old → new` header + a unified diff (±3 lines of context, `@@` hunks, folding beyond 240 lines) plus before/after byte counts / line counts / revision.
    **When to use it**: generative / whole-file rewrites (**no pattern to run**, so `ast_edit.preview` cannot cover them); changes with a pattern still use `preview` (it also carries the residue guard).
    **Three fidelity details**: ① before comparing, **line endings are normalized and reported separately** (a CRLF file vs LF content is not reported as "every line changed"; identical bodies differing only in EOL are reported separately as `eolOnly`); ③ **a trailing-newline-only difference** is also reported separately as `tailOnly` (a line diff can't see it, yet writing would add/remove a newline — this used to be misreported as "no differences"); ② **BOM is treated as file metadata**: the body is compared, but `after.revision` is computed from the bytes as written (so it matches other tools' revision basis).
  - **500 files per page, and you can continue past the limit**: paths mode searches at most 500 files per page (sorted by path, **stable order**). Hitting the limit returns `limitReached: true` + **`nextOffset`**, and the output says "use offset:N to continue"; pass that value back as `offset` for the next page (**no duplicates, no gaps**); when there is no next page the field is absent.
    Distinguish two things: **file paging** (`limitReached`/`nextOffset`) and **in-page hit truncation** (`truncated`, controlled by `max_matches`, default 50, max 200 — raise it first if you want everything in one look).
  - **Match text is the first line only by default** (`text_mode`): `line` (default) = only the node's first line (multi-line nodes are collapsed to one line and marked `truncated`), `node` = the whole node source (old behaviour), `none` = no `text` at all (just a list of file/line/kind).
    **Why**: the same query (20 hits) measured **`line` 1,503 tokens vs `node` 2,395 (−37%), `none` 864 (−64%)** — multi-line node source is the most expensive thing in this tool, and "where is this structure" usually only needs a position + first line.
    Use `text_mode:"node"` explicitly when you need full context or plan to rewrite the whole node; `"none"` when you only need counts. The empty `captures` field is also omitted when `capture_names` isn't requested.
- Rewriting: `ast_edit` — **`paths` is required** (omitting it means the entire session working directory; historically that caused 200 files to be modified by mistake).
  The flow is fixed: `preview` (get a `stagedId`) → **confirm the target file count it reports** → `apply {stagedId}` or `reject {stagedId}`.
  apply **validates staleness** (replacement count / per-file counts differ from the preview, or a file has changed ⇒ refuse to run); writes are **atomic** (temp file + rename); symlinks are resolved to their real path and POSIX permission bits are preserved.
  - **Writes take an exclusive lock**: acquire the lock (`O_EXCL`) before writing, then **read → verify sha256 → atomically publish** — a concurrent write by someone else will not be silently overwritten.
    Lock files are placed in the **system temp directory**, named by a hash of the target path, so **no extra files appear in the target directory**; they are deleted when done, and a stale lock older than 30 s (from a previous abnormal exit) is taken over once; if someone really holds the lock, you get a clear error.
  - **Failures say whether the write landed**: errors from the write phase carry `effectState: none | applied | unknown` (with `applied` it lists the files already written and says "partial rewrite state: fix the cause, then preview + apply again to continue").
  - **The preview folds, but does not hide**: small changes (≤ 12 sites) list each site as `-line:col old` / `+line:col new`; large changes switch to **per-file summaries** (the path appears once, the first 3 sites per file are listed, the rest as "… N more sites not listed"), and the last line still gives `N sites total / M files`.
    For site-by-site checking add `previewDetail:"full"`; to fold sooner use `previewDetail:"summary"`. **Why**: listing two lines per site grows linearly with hits (once 3 files / 48 sites ≈ 4,951 characters / 147 lines, most of it repeated paths), while the value of a preview is "see clearly what changes", not "count lines".
  ⚠️ **Using whole-segment metavariables like `$$$BODY` in a template collapses multi-line structures onto one line** (inherent ast-grep template behaviour; the preview names it with `⚠ … collapses a multi-line structure onto one line`); to change only a small fragment, keep the template narrow.
- **`ast_test_rule` output is one line per hit** (`rule @ STDIN line:col-line:col · matched text [A=a B=1]`): the value itself is still upstream JSON, but the rendering no longer prints it in full (a measured hit went from 331 → **29 tok**). On 0 hits it gives actionable advice (check `pattern`/`kind` first; add `stopBy: end` when using `inside`/`has`).
- The rewrite engine is **in-process** (`@ast-grep/napi` + language packages) and **needs and recognizes no external binary or binary-path configuration**; files with unknown extensions are skipped and **explained** in the result; `exec.signal` supports abort (it also runs when the host passes none).

### Renames / global text replacement: use `mode:"literal"`, not AST patterns
- **Why**: AST patterns only match **syntactic positions**. A bare-identifier pattern `ResourceLocation` hits `import`, type declarations and parameter types, but **not qualified/scoped usages** — `X.foo()`, `X::m` (method reference), `instanceof X` (measured in Java: **only 3 of 6 sites matched**). Applying directly produces a **silent half-done rename** with old and new names mixed, discovered only at compile time ⇒ more dangerous than not changing anything.
- **How**: `ast_edit { mode:"literal", ops:[{ pat:"ResourceLocation", out:"Identifier" }], paths:[...] }` — literal replacement on **token boundaries**, **one rule covering import / qualified names / method references / instanceof**, and it edits any text file (no known language or language package required).
  - `wordBoundary` (default `true`): `Old` does **not** accidentally hit `OldSuffix`; for a "plain substring replace" (also renaming same-prefix names, equivalent to the host's `replace_all`) set `wordBoundary:false`.
  - Boundaries are added only on the side adjacent to a word character ⇒ a pattern ending in `;` like `import a.b.C;` matches too.
- **Coverage + post-check (on by default, no parameter to remember)**: for any rule that can define "the old text that should disappear" (literal rules, single-identifier structural rules, literal patterns with no metavariables), the preview prints:
  `coverage: rule "ResourceLocation" → "Identifier" (structural) matched 3 / 6 total occurrences` + `⚠ still 3 sites unedited (A.java:4, A.java:5 …)`.
  - **At apply, residue > 0 is rejected by default** (`force:true` overrides) — the hard gate against "silent half-done work".
  - **0 hits while the text exists** (e.g. `import a.b.C;` as a structural pattern ⇒ 0 hits / 1 occurrence in the file) names "wrong node context" and suggests literal mode.
  - Rules containing metavariables (`const $A = $B;`) cannot define "old text" ⇒ they **explicitly say no coverage statistics were computed** (don't read "no warning" as "verified").
- **Postcondition `verify` (the most general form)**: `verify:[{ text:"ResourceLocation", expect:0 }]` — after the rewrite the text must occur exactly N times (default 0), and it **works for rules with metavariables too**; if not satisfied, apply is rejected (again overridable with `force`). Good for assertions like "after removing an API there should be no calls to it left".
- **Current status of patterns like `import a.b.C;`**: as a **structural** pattern it **does not match** (in the AST it is a statement/node shape, and the node types don't line up with the pattern) ⇒ 0 hits while the text exists, which the tool points out; to change import lines use **literal mode** (or just write the identifier and let literal cover it).

## gotchas

- **`ast_edit`'s residue count only counts "old text in the original file that this rewrite did not cover"** (the definition was corrected): `residue = original occurrences − hits`. So "anchor-preserving" rewrites (where the replacement text contains the old text, e.g. inserting a sentence before `X`, or adding an item to a collection while keeping the original item) are **no longer** misreported as missed edits; conversely, qualified usages that exist **in the original text** but are not matched by the AST pattern, such as `X.foo()` / `X::m` / `instanceof X`, are **still** reported and block apply by default — when that happens, look at the line numbers it lists (from the original file), confirm they are intended, and then `force:true`.

Things we actually hit, and where the output now has guardrails (when you see a hint, follow it):

1. **0 results = fix the input first**: `table_diff`'s `⚠⚠`, `files=0`, `records=0` — the bottom says "cannot compare". Never treat it as "no differences".
2. **Relative-path base = the calling session's workspace**; to read a file in another workspace, pass an absolute path (`.gitignore` not applying across trees is expected behaviour).
3. **Destructive operations always preview first**: `checkpoint action:"restore"` (`confirm:true`), `checkpoint action:"journal_restore"` (`confirm:true`), `ast_edit` (preview→apply). Don't skip the preview.
4. **Ambiguous or cross-target dangerous operations are refused**: ambiguous checkpoint id prefixes, `pruneExtra` across workspaces — the error is by design, not a bug.
5. **Every limit is visible**: file count / copy budget / per-file size / total size / display count — when triggered, there is always a warning with numbers.
6. **Things that live in the journal**: `checkpoint` snapshots and the journal are **global** storage; `prune`/`keep` affect all workspaces — for precise deletion use `drop:[...]`.
7. **Encoding**: BOM is stripped automatically; non-UTF-8 raises a warning; on Windows don't round-trip UTF-8 text through PowerShell 5.1 (it mangles non-ASCII text).
8. **Session logs are append-only multi-frame zstd; never edit events** (the loader validates `seq` continuity; deleting events makes the session permanently unopenable); use `session_export` to extract content.
9. **Bulk replacement without `expectedRevision` — don't use it on critical files**: `file action:"replace"` (and any similar batch-replace tool without CAS) can have the file changed between preview and write, and the overwrite is lost. For renames / global text replacement prefer `ast_edit {mode:"literal"}` — per-file sha256 + exclusive lock + `effectState`, and the preview reports "matched N / M total occurrences".

## dsh-version-support

**This plugin is designed so one codebase supports the 0.2.x / 0.3.x / 0.4.x lines**, declaring `engines.dsh = ">=0.2.0-rc.2 <0.5.0-0"` in `package.json`
(since DSH 0.2.1, a plugin's `engines.dsh` is checked **before activation**: **if the declaration exists, only it is consulted**; only when it is absent are the peer deps on `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*` used;
if it does not match, installation and activation are **blocked** as `incompatible-version` — even profile startup throws, unless there is an exemption record for that "exact host version").

> ⚠️ **The comparison target is the "kernel", not the desktop version number** (corrected after measurement): the DSH NEXT desktop shell was `2.0.22-next`, but its bundled `@deepseek-ai/dsh` (the kernel, i.e. what `dsh --version` prints) is what `engines.dsh` / peer / the exemption table compare against.
> So when you see "desktop 2.x" **do not** widen the range — it was once changed to `<3.0.0-0`, which compared the wrong thing (the desktop number), and has been changed back.
> Criteria: `dsh --version` (= kernel version) + the plugin manager's `incompatible with dsh <version>` log.

- **Family switches (all off by default)**: all seven switches — the six tool families plus the optional `status` check — are **off by default**; after installing, enable the ones you need in "Settings → toolset" (switches **apply live**, no restart needed). The `/toolkit-check` slash command is always available and costs no model-tool schema. **Which families are enabled right now, and how to enable them**: run `/toolkit-check`, or enable the `status` family and call `toolkit_check`; both report each family's enabled/registered state, errors, slash commands, skills and dependency probes from the live implementation.
- **Tested lines**: `0.2.0-rc.2` / `0.2.1-rc.2` / `0.2.1-rc.4` (NEXT 2.0.21 kernel) / `0.2.2-rc.1` (NEXT 2.0.22) / `0.2.2-rc.5` (NEXT 2.0.24) / `0.2.3-alpha.4` (NEXT 2.0.26) / `0.3.0-rc.1` (official 0.3.0-rc.1) / `0.3.0-rc.2` / `0.3.0-rc.3` / `0.3.0-rc.4` / `0.3.0-rc.5` / **`0.4.0-rc.1` (official 0.4.0-rc.1)** all passed the gate, and were verified **at runtime** too (0.2.1: seven sections `apply ok`, the tools of the five families then available verified usable, the settings switch `applies:"live"`, checkpoint's `fs/write-intent`/`fs/edit-intent` pre-images still firing as usual; 0.2.2: seven sections `apply ok`, all six families' tools called one by one, all 31 suites green).
  **The prerelease activation gate was measured**: `<0.3.0-0` kept 0.3.0-rc.1 out, and `<0.4.0-0` kept 0.4.0-rc.1 out (prerelease tag `rc` > `0`); the plugin manager reported `incompatible-version`, with no tools registered at all; relaxing to the next major version restored it (0.3.0-rc.1 with `<0.4.0-0`, 0.4.0-rc.1 with `<0.5.0-0`).
  **0.4.0-rc.1 measured**: after relaxing the range all 14 tools registered, and `file`, `session_list`/`session_read`, `ast_search`/`ast_edit`, `table_peek`, `checkpoint` (journal pre-images for `apply_patch`), `toolkit_check`, `settings.form`, `/checkpoint`+`/rewind` all worked normally.
  The breaking changes in 0.2.1 (removing the `./invariant` export and `@deepseek-ai/dsh-invariants`, splitting the input-area stats line into `activity`/`usage`, dropping `both` from tool display, subpath plugins no longer reading a standalone `package.json`) **none were used by this plugin**; the 0.2.2 removal of the whole `ops_bash`/`ops_read`/`ops_write`/`ops_grep`/`ops_glob`/`ops_discover_tools` group **likewise was not used at all** (the affected package is `dsh-ops`, unrelated to this plugin).
- **How to check yourself before/after upgrading DSH**: when the host version changes, first confirm the `engines.dsh` range still covers it; then restart and look at the beacon (`~/.dsh/dsh-toolkit/_toolkit-load.log`) for the section `apply ok` lines, and whether the family switches are still on the settings page and `applies` is still `live`. For the current runtime state, run `/toolkit-check` (or enable the `status` family and call `toolkit_check`).
- **How to write version branches when you really need them**: prefer **capability probing + fallback** (e.g. take the old path when `ctx.get('invariants') === undefined`) over hard version comparisons; only use the comparison with `getDshRuntimeVersion()` from `@deepseek-ai/dsh-app-boot` when there is no probeable signal. At each branch, write a comment saying "why this branch exists and in which host version it was introduced/removed".
- **A general lesson for the plugin ecosystem** (for users who hit the same problem): for paid/third-party plugins, **one version is not necessarily valid on both lines** — some versions drop the old line to support the new one (declaring an exact version range rather than `>=`). Before upgrading the host or a plugin, run a compatibility decision against the target version first, then decide which version to pin.

## ast-rules

> **Attribution.** This section is adapted from the [`ast-grep-mcp`](https://github.com/ast-grep/ast-grep-mcp) rule guide (`ast-grep.mdc`), licensed under the **MIT** license (commit `b69eb5391bd93d46ef3dec07de814c3c39675c8f`, Copyright (c) 2024 Herrington Darkholme). The full license text is in the repository-root [`THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md).
>
> **Our changes.** The guide was merged into `docs/TOOLKIT.md` as this `## ast-rules` section: the Cursor YAML frontmatter was removed, heading levels were adjusted to fit under `## ast-rules`, and the upstream MCP tool names were mapped to this plugin's tools (`ast_test_rule`, `ast_search`, `ast_dump_tree`, `ast_edit`). This is an English adaptation of the upstream guide, not a translation. The [upstream original](https://github.com/ast-grep/ast-grep-mcp/blob/b69eb5391bd93d46ef3dec07de814c3c39675c8f/ast-grep.mdc) is authoritative; if anything here reads ambiguously, compare with it.
>
> **Maintenance:** the topic slices below are keyed to these headings, so any heading change must be synced with `HELP_TOPICS` in [`lib/ast/help-topics.js`](../lib/ast/help-topics.js) (`test/help-topics-selftest.mjs` checks every one and fails if a heading is missing).
>
> **Note:** the "ast-grep MCP tool usage (upstream)" subsection below describes the **upstream** ast-grep-mcp tools and gives the mapping to this plugin's tools. Elsewhere in this guide, tool references use the plugin names.

### use ast-grep to search code

Your task is to help users write ast-grep rules to search code.
User will query you by natural language, and you will write ast-grep rules to search code.

You need to translate the user's query into ast-grep rules.
Then use this plugin's ast-grep tools (`ast_dump_tree`, `ast_test_rule`, `ast_search`) to develop a rule, test the rule, and search the codebase.

### General Process

1. Clearly understand the user's query. Clarify any ambiguities and, if needed, ask the user for more details.
2. Write a simple example code snippet that matches the user's query.
3. Write an ast-grep rule that matches the example code snippet.
4. Test the rule against the example code snippet to ensure it matches. Use the `ast_test_rule` tool to verify the rule.
   a. If the rule does not match, revise the rule by removing some sub-rules and debugging the unmatching parts.
   b. If you are using `inside` or `has` relational rules, ensure you use `stopBy: end` so the search goes to the end of the direction.
5. Use the `ast_search` tool to search code with the rule.

### Tips for Writing Rules

0. Always use `stopBy: end` for relational rules to ensure the search goes to the end of the direction.

```yaml
has:
  pattern: await $EXPR
  stopBy: end
```

1. If relational rules are used but no match is found, try adding `stopBy: end` to the relational rule to ensure it searches to the end of the direction.
2. Use `pattern` only if the code structure is simple and does not require complex matching (e.g., matching function calls, variable names).
3. Use a full `rule` if the code structure is complex and can be broken down into smaller parts (e.g., find a call inside a certain function).
4. If `pattern` is not working, try using `kind` to match the node type first, then use `has` or `inside` to match the code structure.

### Rule Development Process

1. Break down the user's query into smaller parts.
2. Identify sub-rules that can be used to match the code.
3. Combine the sub-rules into a single rule using relational rules or composite rules.
4. If the rule does not match the example code, revise the rule by removing some sub-rules and debugging the unmatching parts.
5. Use `ast_dump_tree` to dump the AST or dump a pattern query.
6. Use `ast_test_rule` to test the rule against the example code snippet.

### ast-grep MCP tool usage (upstream)

> **Note:** this subsection describes the tools of the **upstream ast-grep-mcp**. The mapping to this plugin's tools is given below; elsewhere in this guide, tool references use the plugin names.

ast-grep mcp has several tools:

- `dump_syntax_tree` will dump the AST of the code; this is useful for debugging and understanding the code structure and patterns.
- `test_match_code_rule` will test a rule against a code snippet; this is useful to ensure the rule matches the code.

Mapping to this plugin's tools:

| Upstream MCP tool | This plugin's equivalent |
| :--- | :--- |
| `dump_syntax_tree` | `ast_dump_tree` |
| `test_match_code_rule` | `ast_test_rule` |
| Upstream MCP code search (as used in General Process step 5) | `ast_search` |

`ast_edit` is this plugin's structural rewrite tool; the upstream guide has no corresponding editing step.

### Rule Format

### ast-grep Rule Documentation for AI assistants

### 1. Introduction to ast-grep Rules

ast-grep rules are declarative specifications for matching and filtering Abstract Syntax Tree (AST) nodes. They enable structural code search and analysis by defining conditions an AST node must meet to be matched.

#### 1.1 Overview of Rule Categories

ast-grep rules are categorized into three types for modularity and comprehensive definition:

*   **Atomic Rules**: Match individual AST nodes based on intrinsic properties like code patterns (`pattern`), node type (`kind`), or text content (`regex`).
*   **Relational Rules**: Define conditions based on a target node's position or relationship to other nodes (e.g., `inside`, `has`, `precedes`, `follows`).
*   **Composite Rules**: Combine other rules using logical operations (AND, OR, NOT) to form complex matching criteria (e.g., `all`, `any`, `not`, `matches`).

### 2. Anatomy of an ast-grep Rule Object

The ast-grep rule object is the core configuration unit defining how ast-grep identifies and filters AST nodes. It's typically a YAML document.

#### 2.1 General Structure and Optionality

Every field within an ast-grep Rule Object is optional, but at least one "positive" key (e.g., `kind`, `pattern`) must be present.

A node matches a rule if it satisfies all fields defined within that rule object, implying an implicit logical AND operation.

For rules using metavariables that depend on prior matching, explicit `all` composite rules are recommended to guarantee execution order.

**Table 1: ast-grep Rule Object Properties Overview**

| Property | Type | Category | Purpose | Example |
| :--- | :--- | :--- | :--- | :--- |
| `pattern` | String or Object | Atomic | Matches AST node by code pattern. | `pattern: console.log($ARG)` |
| `kind` | String | Atomic | Matches AST node by its kind name. | `kind: call_expression` |
| `regex` | String | Atomic | Matches node's text by Rust regex. | `regex: ^[a-z]+$` |
| `nthChild` | number, string, Object | Atomic | Matches nodes by their index within parent's children. | `nthChild: 1` |
| `range` | RangeObject | Atomic | Matches node by character-based start/end positions. | `range: { start: { line: 0, column: 0 }, end: { line: 0, column: 10 } }` |
| `inside` | Object | Relational | Target node must be inside node matching sub-rule. | `inside: { pattern: class $C { $$$ }, stopBy: end }` |
| `has` | Object | Relational | Target node must have descendant matching sub-rule. | `has: { pattern: await $EXPR, stopBy: end }` |
| `precedes` | Object | Relational | Target node must appear before node matching sub-rule. | `precedes: { pattern: return $VAL }` |
| `follows` | Object | Relational | Target node must appear after node matching sub-rule. | `follows: { pattern: import $M from '$P' }` |
| `all` | Array<Rule> | Composite | Matches if all sub-rules match. | `all: [ { kind: call_expression }, { pattern: foo($A) } ]` |
| `any` | Array<Rule> | Composite | Matches if any sub-rules match. | `any: [ { pattern: foo() }, { pattern: bar() } ]` |
| `not` | Object | Composite | Matches if sub-rule does not match. | `not: { pattern: console.log($ARG) }` |
| `matches` | String | Composite | Matches if predefined utility rule matches. | `matches: my-utility-rule-id` |

### 3. Atomic Rules: Fundamental Matching Building Blocks

Atomic rules match individual AST nodes based on their intrinsic properties.

#### 3.1 `pattern`: String and Object Forms

The `pattern` rule matches a single AST node based on a code pattern.
*   **String Pattern**: Directly matches using ast-grep's pattern syntax with metavariables.
    *   Example: `pattern: console.log($ARG)`
*   **Object Pattern**: Offers granular control for ambiguous patterns or specific contexts.
    *   `selector`: Pinpoints a specific part of the parsed pattern to match.
        ```yaml
        pattern:
          selector: field_definition
          context: class { $F }
        ```
    *   `context`: Provides surrounding code context for correct parsing.
    *   `strictness`: Modifies the pattern's matching algorithm (`cst`, `smart`, `ast`, `relaxed`, `signature`).
        ```yaml
        pattern:
          context: foo($BAR)
          strictness: relaxed
        ```

#### 3.2 `kind`: Matching by Node Type

The `kind` rule matches an AST node by its `tree_sitter_node_kind` name, derived from the language's Tree-sitter grammar. Useful for targeting constructs like `call_expression` or `function_declaration`.
*   Example: `kind: call_expression`

#### 3.3 `regex`: Text-Based Node Matching

The `regex` rule matches the entire text content of an AST node using a Rust regular expression. It's not a "positive" rule, meaning it matches any node whose text satisfies the regex, regardless of its structural kind.

#### 3.4 `nthChild`: Positional Node Matching

The `nthChild` rule finds nodes by their 1-based index within their parent's children list, counting only named nodes by default.
*   `number`: Matches the exact nth child. Example: `nthChild: 1`
*   `string`: Matches positions using An+B formula. Example: `2n+1`
*   `Object`: Provides granular control:
    *   `position`: `number` or An+B string.
    *   `reverse`: `true` to count from the end.
    *   `ofRule`: An ast-grep rule to filter the sibling list before counting.

#### 3.5 `range`: Position-Based Node Matching

The `range` rule matches an AST node based on its character-based start and end positions. A `RangeObject` defines `start` and `end` fields, each with 0-based `line` and `column`. `start` is inclusive, `end` is exclusive.

### 4. Relational Rules: Contextual and Hierarchical Matching

Relational rules filter targets based on their position relative to other AST nodes. They can include `stopBy` and `field` options.

#### 4.1 `inside`: Matching Within a Parent Node

Requires the target node to be inside another node matching the `inside` sub-rule.
*   Example:

    ```yaml
        inside:
            pattern: class $C { $$$ }
            stopBy: end
    ```

#### 4.2 `has`: Matching with a Descendant Node

Requires the target node to have a descendant node matching the `has` sub-rule.
*   Example:
    ```yaml
    has:
        pattern: await $EXPR
        stopBy: end
    ```

#### 4.3 `precedes` and `follows`: Sequential Node Matching

*   `precedes`: Target node must appear before a node matching the `precedes` sub-rule.
*   `follows`: Target node must appear after a node matching the `follows` sub-rule.

Both include `stopBy` but not `field`.

#### 4.4 `stopBy` and `field`: Refining Relational Searches

*   `stopBy`: Controls search termination for relational rules.
    *   `"neighbor"` (default): Stops when immediate surrounding node doesn't match.
    *   `"end"`: Searches to the end of the direction (root for `inside`, leaf for `has`).
    *   `Rule object`: Stops when a surrounding node matches the provided rule (inclusive).
*   `field`: Specifies a sub-node within the target node that should match the relational rule. Only for `inside` and `has`.

When you are not sure, always use `stopBy: end` to ensure the search goes to the end of the direction.

### 5. Composite Rules: Logical Combination of Conditions

Composite rules combine atomic and relational rules using logical operations.

#### 5.1 `all`: Conjunction (AND) of Rules

Matches a node only if all sub-rules in the list match. Guarantees order of rule matching, important for metavariables.
*   Example:
    ```yaml
    all:
     - kind: call_expression
     - pattern: console.log($ARG)
    ```

#### 5.2 `any`: Disjunction (OR) of Rules

Matches a node if any sub-rules in the list match.
*   Example:
    ```yaml
    any:
     - pattern: console.log($ARG)
     - pattern: console.warn($ARG)
     - pattern: console.error($ARG)
    ```

#### 5.3 `not`: Negation (NOT) of a Rule

Matches a node if the single sub-rule does not match.
*   Example:
    ```yaml
    not:
     pattern: console.log($ARG)
    ```

#### 5.4 `matches`: Rule Reuse and Utility Rules

Takes a rule-id string, matching if the referenced utility rule matches. Enables rule reuse and recursive rules.

### 6. Metavariables: Dynamic Content Matching

Metavariables are placeholders in patterns to match dynamic content in the AST.

#### 6.1 `$VAR`: Single Named Node Capture

Captures a single named node in the AST.
*   **Valid**: `$META`, `$META_VAR`, `$_`
*   **Invalid**: `$invalid`, `$123`, `$KEBAB-CASE`
*   **Example**: `console.log($GREETING)` matches `console.log('Hello World')`.
*   **Reuse**: `$A == $A` matches `a == a` but not `a == b`.

#### 6.2 `$$VAR`: Single Unnamed Node Capture

Captures a single unnamed node (e.g., operators, punctuation).
*   **Example**: To match the operator in `a + b`, use `$$OP`.
    ```yaml
    rule:
      kind: binary_expression
      has:
        field: operator
        pattern: $$OP
    ```

#### 6.3 `$$$MULTI_META_VARIABLE`: Multi-Node Capture

Matches zero or more AST nodes (non-greedy). Useful for variable numbers of arguments or statements.
*   **Example**: `console.log($$$)` matches `console.log()`, `console.log('hello')`, and `console.log('debug:', key, value)`.
*   **Example**: `function $FUNC($$$ARGS) { $$$ }` matches functions with varying parameters/statements.

#### 6.4 Non-Capturing Metavariables (`_VAR`)

Metavariables starting with an underscore (`_`) are not captured. They can match different content even if named identically, optimizing performance.
*   **Example**: `$_FUNC($_FUNC)` matches `test(a)` and `testFunc(1 + 1)`.

#### 6.5 Important Considerations for Metavariable Detection

*   **Syntax Matching**: Only exact metavariable syntax (e.g., `$A`, `$$B`, `$$$C`) is recognized.
*   **Exclusive Content**: Metavariable text must be the only text within an AST node.
*   **Non-working**: `obj.on$EVENT`, `"Hello $WORLD"`, `a $OP b`, `$jq`.

The [ast-grep playground](https://ast-grep.github.io/playground.html) is useful for debugging patterns and visualizing metavariables.
