# Third-Party Notices

This repository (`dsh-toolkit`) is released under the **MIT** license; see [`LICENSE`](LICENSE) (Copyright (c) 2026 EasyRain).

**This file is the single consolidated place for all third-party content in this repository**: the source of each item, our changes, and the **verbatim full license texts**.
(The MIT obligation is to "keep the copyright and license notice and mark modifications"; those are collected here, while a pointer to this file is kept in the header/opening of each file.)

---

## 1. Bundled with the repository (shipped inside the package) - 3 items in total

| Path in this repository | Upstream | Version / commit | License | Our changes |
|---|---|---|---|---|
| [`lib/search.js`](lib/search.js) | `dsh-ast-grep` (npm) | `0.1.0` | MIT (© 2026 lujunjiehhh) -> [see 1.1](#11-dsh-ast-grep-to-libsearchjs) | **Modified**, see below |
| the **`## ast-rules` section** of [`docs/TOOLKIT.md`](docs/TOOLKIT.md) | the rule guide from [`ast-grep-mcp`](https://github.com/ast-grep/ast-grep-mcp) | commit `b69eb5391bd93d46ef3dec07de814c3c39675c8f` | MIT (© 2024 Herrington Darkholme) -> [see 1.2](#12-ast-grep-mcp-to-the-ast-rules-section-of-docstoolkitmd) | **Modified**, see below |
| [`lib/file/*`](lib/file/) | [`dsh-ops`](https://github.com/T-Auto/dsh-ops) | `0.4.4` (dist) + `0.5.0-alpha3` (source) | MIT (© 2026 T-Auto and the dsh-ops contributors) -> [see 1.3](#13-dsh-ops-to-the-semantics-and-schema-of-libfile) | **Implementation rewritten**; only the contract/semantics are reused |

### 1.1 `dsh-ast-grep` to `lib/search.js`

- **Changes**: (1) The module's bundled help document and the `ast_grep_help` tool were removed (the rule guide is now provided by the `dsh-toolkit-ast-rules` host skill); (2) parameter schemas are normalized for the host, and output/error text is in English with hints added; (3) everything else (`search`/`dumpTree`/`testRule` logic, the language registry, and the tool names) follows upstream.
- **Full license text**:

```text
MIT License

Copyright (c) 2026 lujunjiehhh

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### 1.2 `ast-grep-mcp` to the `ast-rules` section of `docs/TOOLKIT.md`

- **Changes**: (1) The standalone file `ast-grep.mdc` was **merged into** `docs/TOOLKIT.md` (the Cursor YAML frontmatter was removed, and all heading levels were lowered by one); (2) it was reworked as an **English adaptation** based on the upstream English original (the earlier Chinese translation was removed; code blocks, property names, and YAML examples are kept as-is); (3) the upstream MCP tool names were mapped to this plugin's `ast_test_rule` / `ast_search` / `ast_dump_tree` / `ast_edit`, and one formatting leftover was cleaned up. **The upstream original is authoritative for semantics** (links and commit are in the attribution block at the start of that section).
- **Full license text**:

```text
MIT License

Copyright (c) 2024 Herrington Darkholme

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### 1.3 `dsh-ops` to the semantics and schema of `lib/file/*`

- **What changed**: The core of `dsh-ops`'s file tools lives in a **Rust worker** (`native/crates/*`), which a pure-JS plugin cannot reuse, so the **entire implementation was rewritten**.
  Only the **tool contract and semantics** are reused: multi-file / multi-range / encoding detection for `read_files`, binary (hex) handling for `inspect_local_file`,
  `expectedRevision` CAS and atomic writes for `write_file` / `edit_file`, the parameters and failure semantics of `stat/copy/move/remove`,
  and the convention that "failures return a readable reason instead of throwing bare exceptions". (The old `bash` family was removed in 0.13.0; this plugin now uses the host's built-in `pwsh`.)
- **Full license text**:

```text
MIT License

Copyright (c) 2026 T-Auto and the dsh-ops contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## 2. History: formerly bundled, now removed

Earlier versions also bundled two other upstream codebases. **They have been removed from this repository** - not because of a license conflict (both MIT and Apache-2.0 permit compliant incorporation), but to reduce the maintenance surface and dependencies:

| Once included | Upstream | License | Current status |
|---|---|---|---|
| `lib/edit/*` (8 files) | `dsh-ast-edit-tool@0.1.6` | MIT | **Removed** -> self-developed [`lib/ast/edit.js`](lib/ast/edit.js) (in-process `@ast-grep/napi`) |
| `lib/checkpoint/vendor/diff.mjs` + `LICENSE` + `UPSTREAM.md` | `dsh-checkpoint-rewind@0.6.24` | Apache-2.0 | **Removed** -> self-developed [`lib/checkpoint/diff.js`](lib/checkpoint/diff.js). **Therefore this repository currently contains no Apache-2.0 code** |

> These files are still visible in the git history; they exist only in earlier commits.

---

## 3. Everything else in this repository is self-developed

`lib/checkpoint/*`, `lib/session/*`, `lib/tablediff/*`, `lib/ast/*`, `lib/check/*`, `lib/skills.js`, `lib/status.js`, `lib/glob.js`, `lib/file/*`, `lib/deps.js`, `lib/errors.js`, `lib/index.js`, `docs/TOOLKIT.md` (except the `## ast-rules` section), `test/*`.

---

## 4. Runtime dependencies (not distributed with this repository; each ships its own license)

| Dependency | License |
|---|---|
| `@ast-grep/napi` | MIT |
| `@ast-grep/lang-*` (31 language packages) | ISC |
| `yaml` | ISC |
| `zod` | MIT |
| `@deepseek-ai/schemastery` (peer, optional) | See the declarations in its own package |

---

## 5. Acknowledgments

- [ast-grep](https://ast-grep.github.io/) (`@ast-grep/*`) - the plugin's AST search and rewrite capabilities are built on it;
- `dsh-ast-grep` / `dsh-ast-edit-tool` / [`dsh-checkpoint-rewind`](https://github.com/PerryLink/dsh-checkpoint-rewind) - earlier versions provided the AST read-only tool surface, the rewrite tools, and the diff engine, respectively;
- [`ast-grep-mcp`](https://github.com/ast-grep/ast-grep-mcp) - source of the rule guide for the **`dsh-toolkit-ast-rules` skill** (originally the `## ast-rules` section); it is now an English adaptation that echoes its source at the start of the text.

## **Design sources** of the downloader (`lib/download/`) (no code copied; only the model was borrowed)

This plugin's downloader is a **self-developed, zero-dependency implementation**; the following projects were used only to **borrow design and semantics**, and their code **was not copied**.
If any code fragments from them are ported in the future, the corresponding license and attribution will be added here (both Apache-2.0 and MIT permit this, provided the notices are retained).

| Project | License | What was borrowed |
|---|---|---|
| aria2 (https://aria2.github.io/manual/en/html/aria2c.html) | GPLv2 | **Semantics only** (GPL code cannot be incorporated into MIT): `--split` / `--min-split-size` (no splitting below 2×SIZE) / `--max-connection-per-server` / piece selector / `--lowest-speed-limit` (drop slow connections) / `--checksum` / `--continue` / `--dry-run` / `--remote-time` / proxy and request-header semantics |
| AB Download Manager (https://github.com/amir1376/ab-download-manager) | **Apache-2.0** | Engine structure reference: chunks and **dynamic splitting** (`part/PartSplitSupport`), chunk state persistence (`db/PartListFileStorage`), sparse preallocation and chunk math (`utils/SparseFile`, `SplitToRange`), system proxy/PAC (`connection/proxy/*`), failure modes (`PartTooManyError`/`ServerPartIsNotTheSameAsWeExpect`/`FileChanged`/`NoSpaceInStorage`); its CHANGELOG's list of real-world pitfalls is in `docs/DOWNLOAD.md` §4 |
| bezzad/Downloader (https://github.com/bezzad/Downloader) | MIT | `DownloadPackage` = the idea of storing **chunk positions** as the resume state |
| node-downloader-helper (https://www.npmjs.com/package/node-downloader-helper) | MIT | Behavior/API reference (override strategy, progress events, `resumeFromFile` state object); **note that it is single-stream only**, so it is not integrated |
| Gopeed (https://github.com/GopeedLab/gopeed) | GPLv3 | Only its multi-chunk engine idea was reviewed (not used as a code reference) |
