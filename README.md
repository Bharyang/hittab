<p align="center">
  <img src=".github/assets/hittab-icon.png" width="112" height="112" alt="HitTab logo">
</p>

<h1 align="center">HitTab: open source alternative to Claude Code, Codex and OpenCode</h1>

<p align="center">
  A free AI coding agent with a real desktop app. Use Claude, GPT, Gemini or a model on your own computer,
  and switch between them in the same chat.
</p>

<p align="center">
  <a href="https://github.com/Bharyang/hittab/releases/latest/download/HitTab-Setup-x64.exe"><b>Download for Windows</b></a> ·
  <a href="#download"><b>Mac</b></a> ·
  <a href="#download"><b>Linux</b></a> ·
  <a href="https://hittab.com">Website</a> ·
  <a href="#how-hittab-compares">Compare</a> ·
  <a href="#questions">Questions</a> ·
  <a href="https://github.com/Bharyang/hittab/discussions">Discussions</a>
</p>

![The HitTab desktop app: a chat where the AI coding agent builds an online shop for a bakery and ticks off its steps](.github/assets/hittab-desktop.webp)

You describe a change in plain words. HitTab reads your project, edits the files, runs commands and tests, and shows you
everything it changed.

## Download

| System | Status |
| --- | --- |
| Windows 10 and 11 (64-bit) | [Download the .exe](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-Setup-x64.exe) |
| Mac with Apple chip (M1 or newer) | [Download the .dmg](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-mac-arm64.dmg) |
| Mac with Intel | [Download the .dmg](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-mac-x64.dmg) |
| Ubuntu, Debian and Mint | [Download the .deb](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-amd64.deb) · ARM: [.deb](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-arm64.deb) |
| Fedora | [Download the .rpm](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-x86_64.rpm) · ARM: [.rpm](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-aarch64.rpm) |
| Other Linux | [Download the AppImage](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-x64.AppImage) · ARM: [AppImage](https://github.com/Bharyang/hittab/releases/latest/download/HitTab-arm64.AppImage) |

The Mac app is signed. The Windows app isn't yet, so Windows warns you the first time. **A signed Windows version is coming soon.**
See the [code signing policy](./CODE_SIGNING.md) and the [privacy policy](./PRIVACY.md).

**On a Mac:** open the `.dmg`, drag HitTab into Applications and open it. The first time, your Mac asks if you want to open
an app from the internet. Choose **Open**. The Mac app is signed and checked by Apple.

**On Windows:** choose **More info**, then **Run anyway**. PCs with Smart App Control turned on block unsigned apps; please
wait for the signed version there.

**On Linux:** on Ubuntu or Debian, open the `.deb`, or run `sudo apt install ./HitTab-amd64.deb` in your downloads folder. For the
AppImage, allow it to run as a program in its file properties, then open it.

## What it does

- **Works in your project.** It reads your code, edits files, runs commands and tests, and shows every change.
- **Shows its steps.** You see what it is doing, what is done and what comes next, in everyday words.
- **Keeps track of what you ask.** Write while it works and it fits that in, then goes back to the earlier job.
- **Pause any time.** Click the cat on the send button and it takes a nap. Click again and it carries on where it stopped.
- **Clear first steps.** The app shows three ways to get an AI, and can install a free local one for you.
- **Git without the terminal.** Commit, push and open a pull request in the app. The AI can write the message.
- **Runs your project.** Start its commands with one press, in a terminal beside the chat.
- **Uses the web by itself.** It tests the page it just changed, or compares prices, in its own browser while you watch.
- **Picks up where it stopped.** A task that hits a limit waits, and carries on when your usage comes back.
- **Works from your phone.** Connect Telegram with one scan, then give it work, approve what it asks, pause it and update
  the app from anywhere.
- **Any AI model.** Bring a key for Anthropic, OpenAI, Google, OpenRouter and many other providers, or add your own endpoint.
- **Local models.** Run with Ollama or LM Studio and keep your code on your machine.
- **You set the permissions.** Choose what it may do alone, what it must ask about and what it may never do.
- **Splits up big jobs.** Helper agents take parts of a job, and long commands keep running while you talk.
- **Automations.** Have it run a prompt or a command on a schedule.
- **Remembers the work.** Project notes record what's done and what's left, so you can change model without starting over.
- **MCP servers and plugins.** Connect your docs, issue tracker or database from the settings screen.
- **Usage you can see.** Follow tokens and cost for each chat and project.
- **Light and dark themes.** Everything is set in the app, not in a settings file.

## How HitTab compares

| | HitTab | Claude Code | OpenAI Codex | OpenCode |
| --- | --- | --- | --- | --- |
| License | Open source (MIT) | Not open source | Open source command line (Apache 2.0) | Open source (MIT) |
| Models | Many providers, or your own endpoint | Claude models | OpenAI models; others through a config file | Many providers |
| Local models (Ollama, LM Studio) | Yes | Not a built-in option | Yes | Yes |
| To start, you need | A key from any provider, or a local model | A Claude plan, Console account or cloud provider | A ChatGPT plan or an API key | A key from any provider, or a local model |

HitTab also has project memory, automations in the sidebar, usage by chat and project, and settings you never have to open
a file for. See something out of date in this table? Please [open an issue](https://github.com/Bharyang/hittab/issues).

## Questions

### Is HitTab a good alternative to Claude Code?

It is if you like that way of working but want to choose your model. HitTab can use Claude through your own Anthropic key,
and you can switch to another model in the same chat.

### Is HitTab a good alternative to OpenAI Codex?

It is if you want a menu of models instead of one company's. HitTab works with OpenAI's models through your own key, and
with many other providers.

### Is HitTab a good alternative to OpenCode?

Try it if you want a desktop-first app with its own design, and settings you change in the app instead of in a file.

### Is HitTab free?

Yes, the app is free and open source. You pay your model provider for what you use, or nothing with a model on your own
computer. Optional paid plans are on [hittab.com](https://hittab.com/plans).

### Does my code leave my computer?

HitTab runs on your computer and keeps your chats there. The parts of your code a model needs are sent to the provider you
choose. With a local model, they stay on your machine.

## Run from source

Requires [Bun](https://bun.sh) 1.4.4 or later. The desktop app also needs a Rust toolchain.

```bash
git clone https://github.com/Bharyang/hittab.git
cd hittab
bun install
bun run dev:desktop   # desktop app
bun run dev           # terminal version
```

| Path | What it is |
| --- | --- |
| `packages/desktop` | Desktop app (Rust) |
| `packages/cli` | Command-line entrypoint |
| `packages/tui` | Terminal interface |
| `packages/server` | Local server that runs on your machine |
| `packages/core` | Sessions, tools, providers and storage |
| `packages/plugin` | Plugin API |

This repository holds the app. The hosted service at hittab.com is a separate project. To work on HitTab, read
[CONTRIBUTING.md](./CONTRIBUTING.md). If HitTab is useful to you, a star helps other people find it.

## Credits and license

HitTab brings together the best ideas from four coding agents, and will keep learning from all of them:

- **OpenCode**: open source code that HitTab builds on and changes, plus ideas
- **Claude Code**: ideas for the app's design and way of working, and parts of Anthropic's open source examples for coding agents
- **OpenAI Codex**: ideas for the app's design and controls, and parts of its open source instructions for the AI
- **DeepSeek harness**: ideas for how the agent works

Released under the [MIT License](./LICENSE). Copyright and license notices are in [LICENSE](./LICENSE) and
[third-party notices](./packages/desktop/THIRD_PARTY_NOTICES.md). HitTab is an independent project, not affiliated with or
endorsed by the products named here. Their names belong to their owners.
