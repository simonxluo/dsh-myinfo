<div align="center">

<img src="icon.svg" width="108" alt="dsh-myinfo"/>

# dsh-myinfo

**A local-first personal dossier for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) — who I am, what I've done, who's around me, what I've figured out, and what I own.**

[![version](https://img.shields.io/badge/version-0.16.0-0071e3)](https://github.com/simonxluo/dsh-myinfo/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-34c759)](https://github.com/simonxluo/dsh-myinfo/blob/main/LICENSE)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek_Harness-%E2%89%A5_0.2.1--rc.1-8957e5)](https://github.com/deepseek-ai/deepseek-harness)
[![platform](https://img.shields.io/badge/platform-Web_%7C_Desktop-8E8E93)](https://github.com/simonxluo/dsh-myinfo)

🇬🇧 **English** · 🇨🇳 [简体中文](docs/README.zh.md) · 🇯🇵 [日本語](docs/README.ja.md) · 🇪🇸 [Español](docs/README.es.md)

</div>

---

**Upgrading to 0.16.0** · Back up the dossier and its attachments first. MyInfo reads the complete current version 1 document, including the portrait, attachments and ID counters. Missing sections, invalid records and unsupported versions stop the operation and leave the file untouched. Changing `dataFile` selects a different file. Move the dossier and its attachments yourself if you change its location.

## Contents

- [Features](#features)
- [One data source, five surfaces](#one-data-source-five-surfaces)
- [Install](#install)
- [Privacy](#privacy)
- [Documentation](#documentation)
- [Development](#development)
- [License](#license)

---

## Features

- **Identity** — name / gender / birth date (age computed automatically) / birthplace / origin / residence
- **Career** — company, title, period, work content, salary (current job auto-badged)
- **Relationships** — people around you and their relation to you, with groups and tags
- **Reflections** — life notes archived on a dated timeline
- **Life matters** (since v0.11.0) — things with a beginning and an end (an offer, a repayment plan, a move): start node, stage nodes with checkable done marks, status (open / done / dropped), content and involved subjects; open matters surface in the `personal_context` digest with their next pending stage
- **Portrait** (since v0.13.0) — the agent's long-term understanding of you: personality / emotional patterns / behavioral patterns / cognitive traits / current situation … each dimension is a section, every meaningful update is logged to a dated history timeline; maintained by the `personal_profile` tool and shown read-only in the panel's Portrait tab
- **Assets** — bank cards, Alipay / WeChat balances, stock-account cash and holdings (e.g. THS A-share positions), totaled per currency; `refresh-prices` pulls free Tencent quotes (A-share / HK / US) in one call to refresh every holding's live price and market value — tickers only, never account info. Since v0.10.0 the assets panel, dashboard card and overlay pill also track holdings **live**: a session-aware poller hits the free feed every 3 s during market hours (idle off-hours; prices stay in memory) and re-prices positions and totals in real time, A-share style (red = up, green = down)

## One data source, five surfaces

Everything reads and writes one JSON dossier (default `$DSH_HOME/integrations/dsh-myinfo/data.json`, mode 0600; set the plugin config `dataFile` to relocate it — e.g. onto a JuiceFS/NAS mount, which syncs the raw data to cloud storage):

- **Agent tools** — `personal_identity` / `personal_career` / `personal_relations` / `personal_reflections` / `personal_matters` / `personal_assets` / `personal_profile`; record and query straight from chat
- **`personal_context`** — one call returns the whole personal-context digest (identity, current job, key relations, open matters with next stages, latest reflection, asset totals with top holdings), so the agent picks up your background in real time during a conversation
- **`personal_search`** — fuzzy keyword search across all seven domains (identity / career / relations / reflections / matters / accounts / holdings); case-insensitive substring match, space-separated keywords are AND-ed, hits return ids, matched fields and snippets — recall anyone, any company, any stock code, any tag from a single keyword
- **Main panel** (Apple aesthetic, card dashboard) — the sidebar Profile icon opens a card grid: each domain is a card with its summary up front; click a card to dive into the full detail page (back capsule to return). Since v0.13.1 the grid switches column counts only at widths that divide the card count evenly (1 / 2 / 4 / 8 columns, measured on the panel itself, not the viewport), so every row stays full with no blank cells at the end of the last row
- **Asset overlay** — a frosted pill in the bottom-right corner shows your net total; click it for a quick card and a one-tap jump to the panel; refreshes itself every minute
- **Right dock** — a compact profile digest docked into the session's right pane (「Dock to right」 on the main panel, or the dock's guide page)
- **Settings section** — DSH settings → Personal Info, sharing the same five-domain forms
- **Appearance** — the 🌗 → ☀️ → 🌙 three-state switch (follow app → light → dark) on every surface; manual states override the host theme with literal tokens and really take effect, and the third click returns to follow-app

## Reading long records

Open a card to read the full text in the main panel, right dock or settings. Notes preserve newlines on save. The matters card shows the open count and a pending stage. Older notes saved as a single line remain unchanged.

Use `personal_search` with `categories` to find writing material in `reflections`, ongoing plans in `matters`, or work experience in `career`. Portrait sections require an explicit `profile` category. Use `action: "get"` with the matching `id` on the corresponding tool to read just that entry. Existing broad list calls are unchanged. Personal data is not exported to Room.

## Install

Add the [project index](https://raw.githubusercontent.com/simonxluo/dsh-myinfo/main/market/index.json) in DSH plugin discovery and select **dsh-myinfo**. Verify the repository and pinned Git revision before installing. The [community index](https://dshopen.org/zh/plugins/dsh-myinfo/) may show an older reviewed version.

## Privacy

The repository itself ships **no personal data**; runtime data lives under `$DSH_HOME` by default (relocated only if you configure `dataFile` — a synced mount is your explicit choice), and local files excluded by `.gitignore` never enter version control.

## Documentation

- [Requirements & data modeling](docs/requirements.md)
- [Control-flow / data-flow design](docs/design.md)
- [Multi-model workflow review reports](docs/workflow-report.md)

## Development

```sh
npm test   # host-side unit tests against a temp dir; never touches your real dossier
```

## License

[MIT](LICENSE)
