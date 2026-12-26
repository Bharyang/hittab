# Code signing policy

## Today

- **Mac:** signed with the Apple Developer ID of **Ashwini Corp Pvt Ltd** (team `39P7H43437`) and checked by Apple, from the
  Mac downloads of version 1.0.6 on.
- **Windows:** **not signed yet**. We applied to [SignPath Foundation](https://signpath.org), which signs open source
  projects for free, and are waiting for their answer.

You can compare your download with `SHA256SUMS.txt` on the
[release page](https://github.com/Bharyang/hittab/releases/latest). Only that page and hittab.com offer HitTab's
installers.

## How releases are made

- Every installer is built by [GitHub Actions](https://github.com/Bharyang/hittab/actions) from the code in this
  repository, and never on someone's own computer.
- Each release names the commit it was built from.
- A person checks each release and publishes it by hand.

## Who does what

- Committers and reviewers: [Bharyang](https://github.com/Bharyang)
- Approvers: [Bharyang](https://github.com/Bharyang)

Changes from anyone else are reviewed before they are merged.

## What HitTab is built on

HitTab builds on and changes the MIT-licensed code of OpenCode, and includes other open source parts. They are listed in
[LICENSE](./LICENSE) and the [third-party notices](./packages/desktop/THIRD_PARTY_NOTICES.md).

## Privacy

See the [privacy policy](./PRIVACY.md).

## Removing HitTab

- **Windows:** Settings › Apps › Installed apps › HitTab › Uninstall
- **Mac:** move HitTab from Applications to the Trash
- **Linux:** remove the `hittab` package, or delete the AppImage
