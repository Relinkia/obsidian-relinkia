# Relinkia for Obsidian

Sync your notes with [Relinkia](https://relinkia.com) to explore their connections, surface new ideas and chat with your knowledge base.

> This repository contains the source code of the Relinkia Obsidian plugin. It is published from the Relinkia development repository by a release script: please open issues here, but note that changes are made upstream and synchronised at each release.

## What it does

- **Sync**: the notes of your vault are sent to your Relinkia account, which detects their concepts and the links between them. Your notes stay in your vault; the plugin never deletes or rewrites them without an action from you.
- **Side panel**, for the note you are reading:
  - **Chat**: ask questions to your knowledge base; answers cite the notes they rely on.
  - **Connections**: notes and concepts related to the current note.
  - **Spark**: tensions and questions raised by the note.
  - **Evolution**: how the note and its ideas changed over time.
  - **Scope**: the scope the note belongs to.
- **Graph**: an interactive graph of your notes and concepts.

## Platforms

Desktop only: this plugin is not available in Obsidian mobile.

## Installation

1. Install **Relinkia** from Obsidian's Community plugins browser, or download `main.js`, `manifest.json` and `styles.css` from the latest release into `<vault>/.obsidian/plugins/relinkia/`.
2. Enable the plugin in **Settings → Community plugins**.
3. Open **Settings → Relinkia** and log in with your Relinkia account ([create an account](https://app.relinkia.com/signup) if you do not have one).
4. Run the **Import vault** command to send your notes for the first time. Later changes are synced automatically when automatic sync is on, or with the **Sync now** command.

Command names (command palette, ribbon) follow Obsidian's language when the plugin loads: after changing Obsidian's language, restart Obsidian or reload the plugin to see them in the new language.

## Disclosures

### Account required

The plugin needs a Relinkia account. Without one, it does nothing: no note is sent and no feature is available.

### Payment

Relinkia has a free plan with a daily limit of AI actions. Paid plans raise the daily limit. On the Thinker + BYOK plan, the AI actions you trigger are made with your own Anthropic API key and have no daily limit, only an anti-abuse cap (see _Bring your own key (BYOK)_). The current plan and the AI actions left are shown in the plugin settings. Plans are managed and paid on the Relinkia website; payments are processed by Stripe, and the plugin never handles payment details.

### Network use

The plugin contacts **only** the Relinkia service, over encrypted connections:

- `api.relinkia.com` (HTTPS): logging in, syncing your notes, loading the side panel, the graph and Discoveries, and sending your chat questions.
- `api.relinkia.com` (secure WebSocket): live updates when the service finishes processing your notes.

Links in the plugin (sign-up, plan management, web app) open `app.relinkia.com` in your browser; the plugin itself does not load it. If you set a custom server URL in the settings, the plugin contacts that server instead.

### Server-side processing and AI

Your notes are processed on Relinkia servers, scoped to your account: concept detection, connections, discoveries, search and chat. For this, Relinkia sends content to the following service providers:

- **AI models (Anthropic)**: the passages of your notes and the questions needed for each AI action (chat, syntheses, Spark, analysis frameworks, reading reports), and the text of your notes for the background processing of your vault (concept extraction, discoveries). With each chat question, the previous messages of the same conversation are sent as context.
- **Embeddings (Voyage AI)**: the text of your notes, to compute the vectors used to find related notes and passages, and the names, aliases and short descriptions of the concepts detected in your notes, to find similar concepts.
- **Search result ranking (Cohere)**: your question and candidate passages of your notes, to rank them by relevance.

Your email address, your name and your account identifier are never sent to these providers. Each provider handles this content under its own terms and its agreement with Relinkia. The Relinkia service itself is not open source; this plugin is.

### Bring your own key (BYOK)

The Thinker + BYOK plan lets you use your own Anthropic API key, registered in the plugin settings. Only an Anthropic key is supported, and a key can only be registered with this plan. The key is sent to Relinkia, encrypted and stored on Relinkia servers, and is used only for the AI actions of your account. The AI actions you trigger (chat, syntheses, Spark, analysis frameworks, reading reports) are made with your key, on your own Anthropic account: your provider's terms apply to that content. These actions have no daily limit: only an anti-abuse safety cap of 300 AI actions per day applies. Until a valid key is registered, these AI actions are blocked and the plugin invites you to add your key: they are never made with Relinkia's key instead. Relinkia keeps covering embeddings (Voyage AI), search result ranking (Cohere) and the background processing of your vault (concept extraction, discoveries): they always run on Relinkia's accounts, at Relinkia's expense.

### Telemetry

The plugin sends no usage data, analytics or crash reports: it has no client-side telemetry. The Relinkia service records what it needs to run your account, such as the number of AI actions used against your plan.

### Files and ads

The plugin only reads and writes inside your vault. It shows no ads.

### Privacy policy

How Relinkia handles your data: [Privacy policy](https://relinkia.com/privacy).

## Building from source

```bash
npm ci          # installs the exact versions of package-lock.json
npm run build   # produces dist/main.js
npm run lint    # official Obsidian directory lint (eslint-plugin-obsidianmd)
```

Releases are built from this repository by GitHub Actions (`.github/workflows/release.yml`), from `package-lock.json`, with build provenance attestations for `main.js`, `manifest.json` and `styles.css`. To check a downloaded file:

```bash
gh attestation verify main.js --repo Relinkia/obsidian-relinkia \
  --signer-workflow Relinkia/obsidian-relinkia/.github/workflows/release.yml
```

## License

See [LICENSE](LICENSE).
