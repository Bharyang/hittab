<p align="center">
  <a href="https://hittab.com">
    <picture>
      <source srcset="https://hittab.com/brand/files/hittab-wordmark-transparent-dark.svg" media="(prefers-color-scheme: dark)">
      <source srcset="https://hittab.com/brand/files/hittab-wordmark-transparent-light.svg" media="(prefers-color-scheme: light)">
      <img src="https://hittab.com/brand/files/hittab-wordmark-transparent-light.svg" alt="HitTab" height="44">
    </picture>
  </a>
</p>

<h3 align="center">HitTab (Rune)</h3>

<p align="center">
  HitTab Desktop, rewritten from scratch in Rust on Rune.<br>
  10–100× faster and lighter. Native on macOS, Windows, and Linux — and the same app in the browser over WebGPU.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/engine-Rune-242424?style=flat-square&labelColor=161616" alt="Engine: Rune" height="20">
  <img src="https://img.shields.io/badge/backends-Metal%20%C2%B7%20DX12%20%C2%B7%20Vulkan%20%C2%B7%20WebGPU-242424?style=flat-square&labelColor=161616" alt="Backends: Metal, DX12, Vulkan, WebGPU" height="20">
</p>

<p align="center">
  <img src="../../.github/assets/hittab-desktop.webp" alt="HitTab desktop app" width="100%">
</p>

## Download

No Electron, no DOM, no Chromium at startup.

| System | Status |
| --- | --- |
| Windows 10 and 11 (64-bit) | [Download the .exe](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-Setup-x64.exe) |
| Mac with Apple chip (M1 or newer) | [Download the .dmg](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-mac-arm64.dmg) |
| Mac with Intel | [Download the .dmg](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-mac-x64.dmg) |
| Ubuntu, Debian and Mint | [Download the .deb](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-amd64.deb) · ARM: [.deb](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-arm64.deb) |
| Fedora | [Download the .rpm](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-x86_64.rpm) · ARM: [.rpm](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-aarch64.rpm) |
| Other Linux | [Download the AppImage](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-x64.AppImage) · ARM: [AppImage](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-arm64.AppImage) |

## What's inside


- **Windfoil GPU text.** Draws each glyph's exact coverage directly from its vector outline on the GPU, so text stays sharp while zooming or moving.
- **Zero Chromium at startup.** The built-in browser pane (`⌃⌘B` / `Ctrl+Alt+B`) fetches an isolated CEF sidecar (`apps/browser-engine`) lazily on demand. If you never open it, you never pay for it.
- **Real native engines.** **Ghostty-VT** (`libghostty-vt`) terminal tabs, virtualized syntax-highlighted code and split diffs (`hittab-code-view`), native GPU ```` ```ui ```` generative UI and vector diagrams (`rune-parts`), lazy-downloaded Word/Excel/PowerPoint previews (`apps/office-engine` + `office-protocol`), local **Hex** voice dictation (`hex-client`), crash-safe SQLite with an mmap draft journal (`hittab-storage`), and 64 locales with RTL.
- **0 ms UI iteration.** Built-in Psychoscript JS plugins (`plugins/*`) reload live in place with `--plugin-hot` without touching `rustc`.
- **Headless eyes, zero tests.** By policy, this workspace (`packages/desktop`) has no automated tests or mocks (*"Application code is truth"*, see [AGENTS.md](AGENTS.md)). The binary renders any scene or 111-story playground view offscreen to PNG (`--snap`), dumps its live element tree (`--tree`), and replays scripted input (`--script`).
- **Weird things built right in.** Pull on the final `e` of the wordmark on a new-session tab — something lives inside it, and pulling it out pops the letters into an 800-pin 3D GPU board and Brick Breaker with synthesized sound (`features/egg`). Press `⌘⇧⌥R` (`Dev › Rewind`) to enable Rewind recording (off by default), then press it again to freeze the last minute of layout frames and scrub a glitch frame by frame.

## Run from source

Run all `cargo` and `scripts/*` commands below with `packages/desktop` as the working directory (`cd packages/desktop`), or run `bun run dev:desktop` from the monorepo root:

```sh
cd packages/desktop
cargo run -p hittab-desktop -- --live
```

For fast local iteration (skips debuginfo, Office fonts, and standalone story modules, and enables Psychoscript JS `--plugin-hot` live reload):

```sh
scripts/dev-fast.sh          # macOS / Linux
pwsh scripts/dev-fast.ps1    # Windows
```

To scaffold a new Psychoscript JS plugin (`plugins/<id>/`) or decoupled Rust feature crate (`features/<id>/`), run `scripts/new-feature.sh` (or `pwsh scripts/new-feature.ps1`). See [docs/fast-builds.md](docs/fast-builds.md) for profiles, `sccache`, and fast linkers, and [`crates/hittab-plugin-spec/docs/writing-a-plugin.md`](crates/hittab-plugin-spec/docs/writing-a-plugin.md) for the plugin guide.

### Other targets

| Target | Command |
| --- | --- |
| **Standalone `session-view` playground** (no server) | `cargo run -p session-view --example read_only` |
| **Local macOS `.app`** (`~/Applications/HitTab (Rune).app`) | `apps/desktop/scripts/dev.sh` (or `--release`) |
| **Browser `wasm32`/WebGPU** (`apps/web`) | `pwsh scripts/web.ps1` |

> **Release builds:** `--profile release` is what ships — fat LTO, one codegen unit, plus the PGO profiles in `apps/desktop/pgo/` via `pwsh apps/desktop/scripts/release.ps1` (Windows x64) and `apps/desktop/scripts/build-app.sh` (Apple Silicon macOS). A plain `cargo build --release` omits the PGO profile and takes 25–60 minutes and ~10 GB RAM for one `rustc`. Use `--profile release-quick` or `--profile release-thin` for fast optimized iteration ([docs/fast-builds.md](docs/fast-builds.md)).

## Architecture

Organized by **progressive disclosure** across four tiers: start at Tier 1 and step down only when a feature needs lower-level metal. Full crate inventory, dependency graph, and wiring guide live in [ARCHITECTURE.md](ARCHITECTURE.md).

<p align="center">
  <picture>
    <source srcset="docs/assets/architecture-dark.svg" media="(prefers-color-scheme: dark)">
    <source srcset="docs/assets/architecture-light.svg" media="(prefers-color-scheme: light)">
    <img src="docs/assets/architecture-light.svg" alt="HitTab (Rune) four-tier progressive disclosure architecture" width="100%">
  </picture>
</p>

| Tier | Path | Purpose |
| --- | --- | --- |
| **Tier 1** | `plugins/*` | Built-in Psychoscript JS plugins (panels, dialogs, commands, server sources); hot-reloads without touching Rust |
| **Tier 2** | `features/*` | Decoupled Rust feature crates (`hittab-feature-*`) with zero cross-feature deps and non-generic `&mut dyn *Host` boundaries |
| **Tier 3** | `crates/*` | Shell kernel (`hittab-kernel`), UI foundation (`hittab-ui`), headless runtime (`hittab-runtime`), platform/storage/search/i18n/plugin-runtime libraries, and embeddable crates (`session-view`, `hittab-code-view`, `hittab-kit`, `rune-parts`, `terminal`, `browser-pane`, `office-preview`, `project-icon`, `hex-client`, `otlp-lite`) |
| **Tier 4** | `apps/*` | Host shells and packaging: `apps/desktop` (`hittab-desktop` lib + native bin), `apps/web` (`hittab-web` wasm32/WebGPU), `apps/installer` (`hittab-rune-setup`), and `apps/browser-engine` (on-demand CEF sidecar, excluded from workspace) |

<details>
<summary><strong>Embedding <code>session-view</code> in another Rune app</strong></summary>

<br>

Add git dependencies from `Bharyang/hittab` pinned to a commit rev matching your `anomalyco/rune` pin (Cargo resolves workspace crates in `packages/desktop/crates/*` by package name):

```toml
hittab-kit = { git = "https://github.com/Bharyang/hittab", rev = "<rev>" }
session-view = { git = "https://github.com/Bharyang/hittab", rev = "<rev>" }
```

Hold a `session_view::ViewState` on your app state (calling `view.setup(waker, headless)` during setup), implement `session_view::TimelineHost` (using `session_view::delegate_view_state!` for the state accessors), drive `session_view::poll(s, now, tx)` each frame, and render `session_view::read_only(s, p, id, transcript)` or `session_view::timeline_area(s, p, id, transcript, pills, header)` alongside `session_view::overlays(s, p, cx)`. See [`crates/session-view/examples/read_only.rs`](crates/session-view/examples/read_only.rs) for a complete minimal host.

</details>

## Checks

This workspace (`packages/desktop`) has no automated tests (see [AGENTS.md](AGENTS.md)). Verify changes by running the app and the cheap pre-push guardrails (architecture layers, file size, folder shape, dialog sizes, and generated tables; rules in [ARCHITECTURE.md](ARCHITECTURE.md)):

```sh
scripts/guardrails.sh          # macOS / Linux / Git Bash
pwsh scripts/guardrails.ps1    # Windows PowerShell
```

Run `scripts/clippy.sh` separately for workspace-wide `-D warnings` checks across feature sets.
