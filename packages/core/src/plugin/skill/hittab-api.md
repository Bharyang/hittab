## [API](https://hittab.com/docs/build/api)

HitTab exposes an HTTP API from its server.

Use your built-in tools first (including `tools.hittab.*` and other Code Mode
namespaces in `search(...)`). Only fall back to `fetch("hittab:///api/...")`
for things they do not cover. It reaches this HitTab server,
already signed in, and uses the session's directory. The `sessionID` global
holds the calling session's ID:

```js
const session = await (await fetch(`hittab:///api/session/${sessionID}`)).json()
```

Read `skill://hittab/api.md` for the available endpoints, then the file it
points to for the group you need.
