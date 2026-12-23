# Vinkius: AI agents inside your vault

**The chat lives where your notes live.** Vinkius carries the agent runtime into your vault: open a session, pick a space, type what needs doing, and the answer streams in as the run happens. The record lands where your notes live, in markdown you own.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Obsidian 1.4.0+](https://img.shields.io/badge/obsidian-1.4.0%2B-702c8f)](https://obsidian.md)
[![Platform: Desktop + Mobile](https://img.shields.io/badge/platform-desktop%20%2B%20mobile-informational)](https://obsidian.md)
[![Connectors](https://api.vinkius.com/badges/connectors.svg)](https://obsidian.vinkius.com)

[![Vinkius running inside Obsidian](assets/vinkius-plugin.png)](https://obsidian.vinkius.com)

## 15,000+ connectors. All inside Obsidian.

Your vault is the best context an agent can read. Vinkius points it at the tools you already use: email, calendar, CRM, cloud drives, databases. The agent runs the work, and the record stays in markdown you own.

Gmail · Outlook · Slack · Microsoft Teams · Google Calendar · HubSpot · Salesforce · Shopify · Stripe · PayPal · Notion · Google Sheets · Google Drive · Trello · Airtable · monday.com · Zendesk · Intercom · Mailchimp · Klaviyo · Google Ads · Meta Ads · LinkedIn · Snowflake · BigQuery · PostgreSQL · Amazon · Vercel · Microsoft 365 · QuickBooks

**Your connectors run in any AI client.** Connect once in Vinkius, and the connector reaches Obsidian, Claude, Codex, ChatGPT and Grok. The tools stay connected, the clients stay yours, and the record stays in your vault.

## Why Vinkius

Most tools make you carry your notes to the agent. Vinkius carries the agent to your notes.

- **Your notes are the context.** The agent reads the notes, folders and selections you point it at. Nothing to paste into a chat tab: the work starts from what you already wrote.
- **The record is yours.** Finished runs write a transcript and an artifact into your vault, in markdown you own: status, cost and duration in real numbers. Search it, link it, keep it beside your other notes.
- **It looks like Obsidian.** Sessions arrive in the sidebar using the navigator classes and tokens your theme already paints. No custom skin, no browser tab, no second app to learn.

## What it does

- **Sessions in your sidebar.** Spaces, pinned sessions, search, dates grouped by day, relative time and live spinners, all in the native navigator shape your theme already paints.
- **Live runs.** The answer streams in from the run journal: steps, reasoning, plan and subagents render as they happen.
- **Steer mid-run.** Send a follow-up to redirect a running agent, or stop it cold. You stay the director.
- **Decide in place.** Permission cards (approve once, always allow, reject) and question cards (choices or free text) resolve in the chat, not in a browser.
- **Refusals, honestly.** When a run needs a plan or credits, the card names the reason in plain words and links the pricing page.
- **MCP connectors.** Name a connector in your message and the run calls it while it works. Through the Vinkius platform, your agents reach a catalog of more than 15,000 MCP connectors: email, code, web, data and whatever you connect to your organization.
- **Rich answers.** A comparison reads as a table, a figure as a chart, a step set as a timeline, drawn live in the chat.
- **Bring your vault in.** Attach a note, a folder, a selection, or a batch of notes to the next message. Canvas boards travel as structured context too.
- **Knowledge library sync.** The plugin syncs your vault's documents into the Vinkius knowledge library: text and binaries (PDF, Office, spreadsheets), with dedupe, quota checks and a live ingestion status. Attach a document to the composer and the agent reads the indexed copy, whatever its size.
- **Bring your own keys.** Provider presets (20, plus one for OpenAI-compatible endpoints), with a console guide for the providers you use. Keys stay write-only: the API never returns your key.
- **See the cost.** Tokens, cost, cache hit and prompt composition read live, so the spend is never a surprise.
- **Quick ask, inline.** Select a passage, then run "Quick ask" from the command palette or the note's right-click menu. The panel opens over the note: the answer streams in, and you copy it, insert it at the cursor, or replace the selection.
- **Chat back into your notes.** Select a passage inside a chat message, or hover any message, then copy it, copy it as Markdown, or insert it into the active note. With no note open, the text lands in `Vinkius/Capture.md`.
- **Saved commands.** Saved commands live under `Vinkius/Commands/`: name the file, write the prompt, and the command palette learns it. `{{selection}}` and `{{note}}` fill themselves from the note you are working in.

## A run, start to finish

You set the goal. The agent plans the work, works out loud, and hands back a checked result: costed, and on the record.

- **Send the goal.** Type what needs doing into the composer, in the session you picked. The run starts.
- **Watch the plan.** The agent lays out the steps and reshapes them as it learns more.
- **Watch it work.** Steps, reasoning, and the narration stream into the journal as the run happens.
- **Approve the sensitive parts.** When the agent wants to do something meaningful, a permission card asks. Approve once, always allow, or reject.
- **Keep the result.** The finished run writes a transcript and an artifact into your vault, with real status, cost, and duration.

Concrete examples, from the connectors people run daily:

- "Summarize my unread mail into today's note." The answer lands in the daily note.
- "Summarize today's #design channel into a note." The digest stays in the vault.
- "List the issues assigned to me this week." The list lands in the daily note.

## Install

1. Download `manifest.json`, `main.js` and `styles.css` from [the latest release](https://github.com/vinkius-labs/obsidian-ai-agents/releases).
2. Place them in `<vault>/.obsidian/plugins/vinkius/`.
3. Enable the plugin in Settings → Community plugins.
4. Open the sidebar, approve the device code, and start your first session.

The plugin reads its files on boot, so updates are new files and a restart.

## Commands

| Command | What it does |
|---|---|
| New session | Create a session in the active space |
| Open sessions | Reveal the sessions sidebar |
| Open knowledge library | Open the knowledge library panel: search, browse, and manage the indexed documents |
| Delegate to agent | Send the selection (or the whole note) as your next message |
| Attach context from the vault | Attach a note or a selection to the next message |
| Quick ask | Ask about the active note without leaving it |
| Sync vault to Knowledge Library | Sync the vault's documents into the knowledge library |
| Attach selection to session | Send the selected passage of the active note into the session context |
| Stop run | Halt the live run |

Saved commands appear in the palette under their own names, and can keep a model of their own.

## Settings

- **Account:** sign in, sign out, open the pricing page.
- **Organization:** the organization your runs act as.
- **Default model:** shows the session's picked model; the fine choices live in the Vinkius web app.
- **Vault folders:** where the transcripts and the run artifacts land (`Vinkius/Sessions`, `Vinkius/Artifacts`).
- **Knowledge:** opt into the sync, choose the folders it covers, watch the library usage, and run "Sync now" on demand.

## Network and account

- A Vinkius account is required. Sign-in runs through the device flow: approve the code in your browser. The plugin is MIT and free; runs execute on your Vinkius plan, and a refusal card names the reason when a run needs more.
- The Vinkius endpoints carry your sessions and workspace state (`api.vinkius.com`) and stream the live run journal (`agents.vinkius.com`). `cloud.vinkius.com` opens in your browser for the pricing page and the web app.
- The map features draw tiles from `tile.openstreetmap.org`, geocode places through `nominatim.openstreetmap.org`, and lay routes through `router.project-osrm.org`. The image attachment flow searches `api.openverse.org` for open-licensed photos. These calls go out only when you use those features.
- Bring your own keys: provider keys you configure in the settings let the plugin call that provider's API directly with your key.
- The plugin sends no telemetry beyond the API calls it makes.

## Security and privacy

- On desktop, the tokens live in the OS keychain through Obsidian's native `app.secretStorage` (app 1.11.4+, backed by Electron's `safeStorage`: DPAPI on Windows, Keychain on macOS, libsecret on Linux), sealed outside the vault, so sync, backups and git never carry them. Signing out deletes the secret entry, and the refresh flow rotates tokens on its own. If a token leaks, revoke the device from your Vinkius account.
- On mobile, the OS keychain is not available and the tokens stay in `data.json` inside the plugin folder (plaintext on disk). The plugin warns you at startup in that case.
- The plugin never logs tokens.
- No remote code runs inside the vault.
- The vault stays on your device unless you enable the knowledge sync, which carries the scoped folders to your organization's knowledge library. Execution happens on the Vinkius runtime, under your organization's plan.

## FAQ

**Does my vault leave my machine?**
No. The vault stays on your device. Runs see only what you send them, and the knowledge sync is opt-in, folder by folder.

**Does it only answer, or does it act?**
It acts. Runs execute steps, you steer them live, and the sensitive parts wait for approval. The transcript lands in `Vinkius/Sessions`, the artifact in `Vinkius/Artifacts`, and your notes stay yours: the plugin never edits a note you wrote.

**Which models can I run?**
Whatever your organization provides, or your own keys: provider presets with a console guide, plus one for OpenAI-compatible endpoints. Your own models never spend plan credits.

**How does the agent see my notes?**
You point it: a note, a folder, a selection, or a canvas board. With the knowledge sync on, the scoped folders become searchable context in your runs.

**Is the plugin free?**
The plugin is MIT. Runs execute on your Vinkius plan; a refusal card names the reason when a run needs more.

**How do I update?**
Download the new release files into the plugin folder and restart Obsidian. The plugin reads its files on boot.

## Links

- [Releases](https://github.com/vinkius-labs/obsidian-ai-agents/releases) · [obsidian.vinkius.com](https://obsidian.vinkius.com) · [pricing](https://vinkius.com/en/pricing) · [connector catalog](https://vinkius.com/en/explore-apps)
- [GitHub: vinkius-labs/obsidian-ai-agents](https://github.com/vinkius-labs/obsidian-ai-agents)

## Development

The plugin is TypeScript, bundled with esbuild. The repo carries the smoke suites, the CSS gates and the bundle gates under `test-harness/`:

```bash
npm install
npm run typecheck
node test-harness/bundle-check.cjs
```

Bug reports, ideas and pull requests live in the [issue tracker](https://github.com/vinkius-labs/obsidian-ai-agents/issues).

*MIT © 2026 Vinkius*