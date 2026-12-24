# U01: a broken custom `hittab` theme falls back to the built-in one

**TypeScript.** A custom theme file named `hittab` replaces the built-in `hittab` theme
(`packages/tui/src/theme/index.ts:42-52`), and `hittab` is the theme every failed theme falls back to. When the
custom `hittab` is malformed, that fallback fails too: the `selected` memo rethrows for `hittab`
(`packages/tui/src/context/theme.tsx:298-308`), so the TUI stops. For example, `setCustomThemes({ hittab: { base:
{} } })` makes `parseTheme(allThemes().hittab)` throw `Invalid theme: hittab value is an invalid value`.

**Rust.** `ThemeState` (`crates/ui/src/theme/state.rs`) shows the failed theme's error toast as for any broken
theme, then loads the built-in `hittab` theme and logs `custom theme hittab: <message>; using the built-in
hittab theme`. This holds whether the broken custom `hittab` was selected or was the fallback of another theme
(a broken custom theme, or `system` without a terminal palette).

**Reason.** Defects the TypeScript client shares are fixed in Rust and recorded as deviations. A broken theme file should not stop the client.
