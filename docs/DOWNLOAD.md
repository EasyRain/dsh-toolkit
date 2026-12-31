# The downloader (`lib/download/`) — design and sources

> Origin (**a sample measured on the author's machine**): **direct connections from the host were fine, but anything through a proxy stalled**, while the same link was fast in other downloaders — **whether direct or proxied is faster depends on your network**, so this tool probes first and then decides.
> Goal: a zero-dependency, multi-threaded, resumable download tool that follows the system proxy and local proxy software (if you use one; with no proxy installed it goes direct), integrated into this plugin.

## 1. Why implement it ourselves (after looking at existing tools)

| Project | License | Verdict |
|---|---|---|
| [aria2](https://aria2.github.io/manual/en/html/aria2c.html) | **GPLv2** | Its model is the most mature, but **we cannot copy the code** (this plugin is MIT) => borrow only the **semantics**: `-s/--split` (connection count), `-k/--min-split-size` (no split below 2×SIZE), `-x/--max-connection-per-server`, piece + `--stream-piece-selector`, **`--lowest-speed-limit` (drop slow connections)**, `--checksum`, `--continue`, `--dry-run`, `--remote-time`, and the whole proxy/Cookie/Referer/Header set |
| [ab-download-manager](https://github.com/amir1376/ab-download-manager) (an implementation the author used for reference) | **Apache-2.0** | **Can be borrowed from and ported** (keep attribution/NOTICE). The engine lives in `downloader/core/.../ir/amirab/downloader/**`, and the file names already state the architecture: `part/{Part,PartDownloader,PartSplitSupport}` (**chunking and dynamic splitting**), `db/{IDownloadPartListDb,PartListFileStorage,TransactionalFileSaver}` (**chunk-state persistence**), `utils/{SparseFile,SplitToRange}` (**sparse preallocation + chunk math**), `connection/proxy/{ProxyStrategy,SystemProxySelectorProvider,AutoConfigurableProxyProvider}` (**system proxy/PAC**), and the exceptions `PartTooManyError / ServerPartIsNotTheSameAsWeExpect / FileChanged / NoSpaceInStorage` (**failure modes that must be handled**). The CHANGELOG also gives a **list of real-world pitfalls** (see §4). This repository **does not copy its code**; it borrows only the design, and if a fragment is ported later, Apache-2.0 attribution will be recorded in `THIRD-PARTY-NOTICES.md`. |
| [bezzad/Downloader](https://github.com/bezzad/Downloader) (.NET) | MIT | Borrow the idea from `DownloadPackage` of saving **chunk positions** (a chunk position is a resume point) |
| [node-downloader-helper](https://www.npmjs.com/package/node-downloader-helper) | **MIT, zero dependencies, 50 KB** | The closest Node library, **but single-stream only** (resume means "restart/continue"; there are no multi-connection chunks) => integrating it cannot fix "connections being throttled" (some proxies throttle per connection), so we only reference its API/behaviour (override strategy, progress events, the `resumeFromFile` state object) |
| Gopeed | GPLv3 | Reference only (multi-chunk engine) |

## 2. Our model (`engine.js`)

- **Automatic thread count** (the user asked for "few threads for small files, more threads for large files, and manual override"): `planThreads()` = **size tier** (**progressive 1/2/4/8/16**: `<1 MB→1`, `<8 MB→2`, `<64 MB→4`, `<512 MB→8`, `≥512 MB→16`) × **measured gain** (the probed `aggregate ÷ median single connection`; `<1.8×` ⇒ halve it, because the bottleneck is not per-connection throttling) → then capped by the "number of useful chunks". **Automatic cap 16** (32 easily annoys servers); manual can go up to 32. The output echoes the rationale.
- **Tail acceleration `tailBoost`** (on by default): during the tail phase, when a chunk's rate stays below "the best rate seen in this job" (the baseline prefers the probed median per-connection rate) for 2 consecutive samples ⇒ **disconnect and reconnect** (the equivalent of a user manually pausing/resuming; the new connection gets a fresh share of the bandwidth); if there are idle connections at that moment, also split the remaining range in half and throw it back into the queue. In the fixture scenario on the author's machine, **13.9 s → 7.2 s** was measured (timings vary by machine; the fixture is in `test/download-selftest.mjs`).
  - Two tuning knobs **for self-tests only** (their defaults are the production behaviour; don't set them in normal use): `DSH_DOWNLOAD_SLOW_CHECK_MS` (the sampling interval for slow tails/slow chunks, default 2000) and `DSH_DOWNLOAD_STALE_STRIKES` (how many consecutive "slow" verdicts before acting, default 2). The self-test lowers the interval to 300 ms — otherwise that stretch would wait over twenty seconds at the real cadence.
- **Adapting to sites that limit connections**: 403/429/503 ⇒ **lower concurrency + put that chunk back in the queue (never fail the whole download)**, obey `Retry-After`, **remember the measured cap per host** (the next run against the same host starts at that cap; the fixture observed zero rejections on the second run), and while "consecutive successes with no rejection for 8 s" holds, probe upward conservatively (at most 3 times per download) to find the real limit.
- **Hard chunk lower bound and coverage**: a split requires both halves to be ≥ `max(512 KB, minSplitSize)`; a chunk is split at most 2 times, and the whole package at most 2048 chunks; tiny chunks are merged into a neighbour; **before writing to disk, verify that "every chunk is complete + coverage of 0..total-1 has no holes"**; otherwise error out and keep the `.part` (preventing "a missing chunk yet a successful rename").
- **Chunk queue + work stealing**: chunks are sized at `total/(threads*4)` (clamped between `minSplitSize` and 32 MB); the N workers take the next chunk whenever one is free ⇒ fast connections do more work (corresponding to aria2's piece + selector);
- **`minSplitSize`**: a tail smaller than this is merged into the previous chunk (not fragmented);
- **Dynamic splitting (in the spirit of `PartSplitSupport`)**: when a chunk's speed stays below `lowestSpeedLimit` (default **8 KB/s**) for 3 consecutive measurements (one every 2 s) ⇒ **split the middle of its remaining range and throw the second half back into the queue**, where another worker will pick it up ⇒ **a stuck connection no longer holds up the whole package** (one of the countermeasures for "some links stall through a proxy");
- **Resume**: data is written to `<to>.part`, progress (per-chunk `start/end/done`) to `<to>.part.manifest.json`; before resuming it compares `finalUrl/total/etag/last-modified`, and **restarts if the remote changed** (so two versions are never stitched into a corrupt file); after a mid-chunk drop it re-requests from `start+done`;
- **Atomic rename at the end**: only after the length check + **unconditionally self-computed sha256** (compared when an expected value was given; a mismatch deletes the `.part`) pass does it `rename(.part → to)`;
- **Fallback**: if Range is not supported ⇒ explicitly fall back to **a single stream**, never pretend to be multi-threaded;
- **Rate limit**: `speedLimit` (bytes/s, a simplified token bucket); **retries**: 3 per chunk + backoff.

## 3. Network layer (`net.js`, zero dependencies)

- **Follow redirects** (default 6 hops; in practice npm mirrors redirect 302 to a CDN first);
- **Proxy semantics** (settled): `auto` **follows the system proxy settings** and does not second-guess by domain — if you use local proxy software in PAC/rule mode, **the proxy** decides what is direct and what is proxied (in global mode everything goes through the proxy); to bypass it, set `proxy:'direct'` **explicitly** (whether direct or proxied is faster depends on your network, so do this only when you **know** that address is faster direct); `NO_PROXY` still applies as usual.
- **Proxy**: `auto` (default) searches a four-level chain and **reports the source truthfully** (items 1/2 are Windows behaviour; other platforms use item 3, environment variables, + item 4, port probing):
  1. **Registry static proxy** (`ProxyEnable=1` + `ProxyServer`);
  2. **The proxy literal inside PAC** (★ a sample measured on the author's machine: the local proxy app runs in **PAC mode** — `AutoConfigURL=…/commands/pac` with `ProxyEnable=0`, so reading only the static proxy would "detect nothing"; it now fetches the PAC text and extracts the `PROXY host:port` literal inside it (on this machine that was `127.0.0.1:7890`; 7890 is a common mixed port, not guaranteed), **without executing JS** — the actual address and port depend on your proxy configuration);
  3. Environment variables `HTTPS_PROXY/HTTP_PROXY/ALL_PROXY`;
  4. **Probe common local ports** (7890 is the most common mixed port (no guarantee you use it) / 7891 / 10809 / 10808 / 1080 / 8889; the first with a working TCP connection is adopted, and its source is labelled `probed port N`).
  You can also pass the proxy you are using explicitly, e.g. `http://127.0.0.1:7890` (7890 is a common mixed port, not guaranteed), `socks5h://user:pass@127.0.0.1:7891` (**SOCKS5 remote hostname resolution + RFC1929 authentication**); `ProxyOverride`/`NO_PROXY` bypass rules work the same in PAC mode;
- For HTTP proxies, https targets go through a **CONNECT tunnel** and http targets through absolute-form requests; `NO_PROXY/ProxyOverride` bypass rules are supported;
- **When the proxy is unreachable, report it clearly** (`pingProxy` probes first), **never silently go direct** (that would look like "the proxy had no effect but the download succeeded");
- **Do not send `Accept-Encoding: gzip`** (Range + gzip returns wrong bytes; aria2 disables it by default too).

## 4. **Real-world pitfalls** distilled from the AB Download Manager CHANGELOG (handled one by one)

| What they hit | Our countermeasure |
|---|---|
| "some webservers does not respect requested range **at first place**" | A chunk request returns 200 while `start≠0` ⇒ first **retry the Range request once**; only if that still fails, judge "resume not supported" |
| "**some websites close the connection if we ask for resume support**" | The connection for a Range request is closed ⇒ that chunk falls back to **re-downloading as a single stream without Range** (or the whole package as a single stream), and says so |
| "server changes status code from **206 to 200**" mid-download | Do not reset the whole package: mark the resource "no longer supports Range" and continue with a single-stream resume (keeping the existing .part) |
| "some servers return **256 bytes instead of full size**" | Validate the total size in `Content-Range`; if it conflicts with `Content-Length` or is too small, **error out explicitly** instead of silently producing a small file |
| "**Sparse File Allocation**" (1.0.9) | Support sparse/preallocation: `ftruncate(total)` before completion (true sparse files on Windows require FSCTL, which Node has no API for ⇒ at least preallocate to avoid fragmentation) |
| "Use server **Last-Modified** time" (1.0.8) | Optional `remoteTime`: set the mtime from `Last-Modified` after finishing |
| "Default thread count **8**" (1.4.3), "default retry **3**" (1.6.x) | Our defaults match (threads 8 / 3 retries per chunk) |
| "**System Proxy** support + **PAC**" (1.5.2) | System proxy ✓ (Windows reads the registry; other platforms read environment variables); PAC ✓ (extracts only the `PROXY`/`SOCKS` literal, does not execute JS; see §3) |
| "**DNS-over-HTTPS**" (1.10.2) | Not done for now (listed as future work: DoH can bypass poisoned DNS resolution; the actual benefit depends on your network) |
| "max concurrent downloads 3" (1.9.0) | Give the three background tools a "simultaneous downloads" parameter |

## 5. Current status

| Component | Status |
|---|---|
| `lib/download/net.js` (redirects/Range/proxy/CONNECT/SOCKS5/bypass/timings) | ✅ Done, verified against a local server |
| `lib/download/engine.js` (probe / chunk queue / dynamic splitting / resume / verification / atomic rename / rate limit) | ✅ Done |
| Engine-layer local fixture (sections 1-6 of `test/download-selftest.mjs` in this repo, runnable offline) | ✅ Passing: probe, 4-thread consistency, repeated mid-stream drops and resume, resume from `.part`+manifest after an abort, sha256 reject/accept, ignore-Range fallback to a single stream, same-name refusal/overwrite, missing-header 403, bad-proxy error; two real bugs were caught and fixed along the way (`'a+'` broke positioned writes ⇒ corrupted content; a server-side drop was misjudged as a user abort) |
| Real-machine validation (against a CDN) | ✅ Probe + single-stream/8-chunk comparison (**a sample measured on the author's machine**: on the Alibaba CDN, single stream 21.5 MB/s vs 8 chunks 18.0 MB/s; speeds vary with the network ⇒ **multiple threads help only when "a single connection is throttled"**, hence probe first and decide after) |
| **One** `download` tool (`action`: `start`/`probe`/`status`/`cancel`; converged from three tools) + a background worker (`worker.js`: detached + status file + cancel flag + resumable after interruption) | ✅ Done; end-to-end acceptance **all 32 assertions green** |
| Self-tests in `test/download-selftest.mjs` (local Range fixture, **runnable offline**) | ✅ Done (32 assertions) |
| Tool-count declaration sync (21→24) / new `## download` section in TOOLKIT / README in Chinese and English / AGENTS / PLAN / package.json | ✅ Done |
| Real-machine validation (against a CDN) | ✅ Probe + single-stream/8-chunk comparison; **a real link downloaded and verified against its sha256** (**a sample measured on the author's machine**: npmmirror → 302 → cdn.npmmirror.com, 4,376,902 bytes, the tool-computed hash ≡ an independent computation; on the small file, 1 thread 24 MB/s vs 8 threads 19 MB/s, speeds vary with the network ⇒ the probe prints `Note       : small file (<16 MB); connection overhead is a large share, so multiple threads may be slightly slower; the benefit shows on large files`) |
| **Local proxy software validation (PAC mode)** | ✅ **A sample measured on the author's machine** (speeds vary with network/time of day): `auto` found the proxy through PAC (on this machine `127.0.0.1:7890`; 7890 is a common mixed port, not guaranteed); **through the proxy, 8 connections totalled 18.7 MB/s (a single connection only 2-2.6 MB/s ⇒ this proxy does throttle per connection, so multiple threads help)**, direct 8 connections 13.4 MB/s, through the proxy 2 connections 6.2 MB/s |

## 6. Planned tool surface

```text
download { url, to?, threads=auto, resume=true, overwrite=false, proxy="auto",
           headers?, cookie?, referer?, sha256?, minSplitSize?, lowestSpeedLimit?,
           speedLimit?, background?, dryRun?/probe? }
  → one call: runs to completion in the foreground (small files) or starts a background job (large files)
download action:"status" { id? | to? }   → progress/speed/downloaded/remaining/chunk health
download action:"cancel" { id | to }     → cancel (keeps .part + manifest, resumable)
```

> Note: this section records the original design sketch. The shipped `download` schema is authoritative: it uses `mode` (`auto`/`foreground`/`background`) rather than `background`, keeps `probe:true` (no `dryRun`), and adds `expectedBytes` and `timeoutMs`. See the `download` section of [`TOOLKIT.md`](TOOLKIT.md) for the current tool surface.

### Status directory and job index

Background job status and logs live in the **workspace** under `downloads\.dsh-downloads\`: `<id>.json` (result record), `<id>.log` (log),
`jobs.json` (**job index**). **No file at all is placed in the target file's directory** — the target directory may be something other programs scan, such as a models directory or a game mod directory, and an extra dot-directory would make them misbehave (observed: after a download, `.dsh-downloads` was left inside `ComfyUI-Shared\models\*\`).

- **To find a record/log**: look directly in the workspace's `downloads\.dsh-downloads\`; only terminal records are rolled over with a **200-entry** cap (assets and download products stay in `downloads\`).
- **Candidate directories** (the search scope for `status`/`cancel`) = the workspace's state directory (`<workspace>/downloads/.dsh-downloads`) + directories registered in the index + **legacy directories from older versions** (`.dsh-downloads` at the workspace root and next to the target directory).
  Legacy leftovers are **read** (old jobs are still manageable by status/cancel) and **retired automatically**: terminal records and logs are removed in place, and an empty directory is removed as well.
  To clear the old leftover next to a particular target directory, call with `to` (`status`/`cancel`/a new download all carry it automatically), e.g. `download {action:"status", to:"<that directory>/<file>"}`.
- **The cancel flag is written to the job's real state directory**, so the worker is guaranteed to see it.

### Audit posture 3: malicious-server fuzzing

Instead of "reading the code and imagining problems", let a server that **cheats randomly by seed** put the engine under pressure (`test/download-fuzz-selftest.mjs`): mid-stream drops/resets, answering a Range request with the whole package (200), lying about `Content-Length` and `Content-Range`, 429/503 under concurrency, deliberate slowdowns, and **deliberately returning bytes that are "well-formed but at the wrong offset"**. There is one core invariant: **never produce a file that is "successful but wrong in content"**.

Three modes and measured results (24 seeds per mode):

| Mode | Success | Clean failure | Violation |
|---|---|---|---|
| `clean` (the server does not tamper with bytes) | 9 | 15 | **0** |
| `sha` (tampering + a `sha256` was given) | 10 | 14 (of which **2 stopped by sha256**) | **0** |
| `corrupt` (tampering + no checksum) | 10 | 12 | 0 (**2 undetectable**) |

Conclusion: **with a checksum value there is no silent corruption**; **without one, "well-formed tampering" is fundamentally undetectable** (2/24 ≈ 8%) ⇒ so the result proactively reminds you to pass `sha256` (many projects / GitHub Releases publish a `.sha256` asset).
To run more seeds: `DSH_FUZZ_SEEDS=60 node test/download-fuzz-selftest.mjs`.
