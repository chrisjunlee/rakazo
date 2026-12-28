# RockHyraxo

[![GitHub stars](https://img.shields.io/github/stars/chrisjunlee/rockhyraxo?labelColor=black&style=for-the-badge&color=B45309)](https://github.com/chrisjunlee/rockhyraxo/stargazers)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-15803D?labelColor=black&style=for-the-badge)](./LICENSE)

![RockHyraxo — Massively parallelized rock hyrax colony](./docs/readme-hero.png)

**RockHyraxo** is a massively parallelized colony of self-hosted AI agents you actually own.

Each rock hyrax is a simple-minded, resilient creature with its own memory, routines, apps, VPN, and
computer. Together they work as a coordinated herd across your own hardware, with the models and
keys you choose.

## Colony Highlights

- **Fleet Mission Control & Approvals Inbox**: Live overview of active agents, pending approvals,
  and fleet health in one view.
- **Massively Parallel Subagent Fan-Out**: Spawn coordinated herds of background helpers with
  auto-coalescing wait barriers and selective attachment sharding.
- **Multiview**: Monitor and steer multiple agents and computers side by side.
- **Recursive Nested Sidebar Sections**: Organize growing colonies into arbitrary hierarchies.
- **Per-Bot WireGuard VPN & Killswitch**: Route each agent through its own WireGuard tunnel with
  killswitch protection.
- **Custom Avatar & Emoji Studio**: Give every hyrax in the colony a distinct visual identity.
- **Self-Signed iOS App**: Build and install the iOS client under your own Apple team without
  paywalls or upstream push services.
- **Local Voice / STT & SearXNG**: Built-in speech-to-text, voice calls, and private self-hosted
  web search.
- **Computers, Routines, Pages & MCP**: Full sandboxed desktops, scheduled/webhook routines,
  shareable live dashboards, and thousands of app integrations.

<table>
<tr>
<td width="50%" valign="top">

### Every hyrax gets a computer

A browser, terminal, files, and a full desktop. Watch it work, take control to sign in, and hand it back.

<img src="./docs/screenshots/readme/computer.png" alt="A bot's Team Computer with a browser open" width="100%">

</td>
<td width="50%" valign="top">

### Herds that work together

Put agents in a group and @mention them. They split the work, check each other, and report back.

<img src="./docs/screenshots/readme/groups.png" alt="A group chat where three bots answer a request together" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Routines

Run an agent on a schedule, from an email, or from a webhook, and inspect every run.

<img src="./docs/screenshots/readme/routines.png" alt="An active weekday routine with its run history beside the bot's chat" width="100%">

</td>
<td width="50%" valign="top">

### Pages

Build live dashboards and documents you can open full screen, share by link, and ask about.

<img src="./docs/screenshots/readme/pages.png" alt="A full-screen growth dashboard a bot built" width="100%">

</td>
</tr>
<tr>
<td width="50%" valign="top">

### Connected apps

Gmail, Slack, GitHub, Notion, Linear and thousands more, plus your own MCP servers and OpenAPI tools.

<img src="./docs/screenshots/readme/integrations.png" alt="The integrations catalog" width="100%">

</td>
<td width="50%" valign="top">

### On every device

Web, desktop, iPhone, iPad, and Android, all connected to your own server.

<img src="./docs/screenshots/readme/mobile.png" alt="The bot list and a chat on iPhone" width="100%">

</td>
</tr>
</table>

## Quick start (published images)

You need Docker Engine (or OrbStack), the Compose plugin, curl, and OpenSSL. No clone or Node install.

```bash
mkdir -p rockhyraxo && cd rockhyraxo &&
curl -fsSLO https://raw.githubusercontent.com/chrisjunlee/rockhyraxo/main/infra/compose/install-images.sh &&
bash install-images.sh
```

Images are published to GHCR at `ghcr.io/chrisjunlee/rockhyraxo/{app,computer,updater}`.
The installer downloads the Compose files, creates `.env` with random secrets, and starts RockHyraxo.
It preserves an existing `.env` when rerun.

Open [http://127.0.0.1:5173](http://127.0.0.1:5173), create an account, and connect a model.
Local Docker computers are enabled by default. Optional remote sandbox providers include `e2b`,
`novita`, `daytona`, `createos`, `boat`, `boxd`, `instabox`, `digitalocean`, and `railway`.

See [docs/self-host.md](./docs/self-host.md) for full self-hosting options and
[SETUP_PROMPT.md](./SETUP_PROMPT.md) for an agent-assisted install.

## Local development (source checkout)

You need Node.js 24.x (24.24.0+) or 26.x (26.15.1+), pnpm 12, and Docker (or OrbStack).

```bash
git clone https://github.com/chrisjunlee/rockhyraxo.git
cd rockhyraxo
pnpm install
pnpm dev
```

## License

Licensed under the [Apache License 2.0](./LICENSE). Originally forked from [Rakazo](https://github.com/elie222/rakazo) by elie222.
