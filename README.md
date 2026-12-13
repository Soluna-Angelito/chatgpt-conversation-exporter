# ChatGPT Conversation Exporter

[![Version](https://img.shields.io/badge/version-3.0.0-blue.svg)](#)
[![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Tampermonkey](https://img.shields.io/badge/Tampermonkey-compatible-brightgreen.svg)](https://www.tampermonkey.net/)
[![ChatGPT](https://img.shields.io/badge/ChatGPT-chatgpt.com-74aa9c.svg)](https://chatgpt.com)

A Tampermonkey userscript for chatgpt.com with three jobs:

- **Export** a conversation as Raw JSON, Clean JSON or Markdown.
- **Keep long pastes inline** instead of letting ChatGPT turn them into a file attachment.
- **Spare the disk**: stop ChatGPT rewriting megabytes of saved state while you type.

Everything is in one panel, behind the round button in the bottom-right corner.

## Features

### Export

- **Always the whole conversation.** ChatGPT loads only the latest turns. An export fetches the conversation from ChatGPT's own server, the way ChatGPT itself does, so you don't have to scroll up first. If the server can't be reached, what the page has already loaded is exported, with a warning.
- **Three formats**: the complete API payload, a simplified JSON, or a readable Markdown document with model names, code blocks and numbered citations.
- **Include thinking** (optional): adds the model's reasoning, as a `thinking` field in Clean JSON and as collapsible blocks in Markdown.
- **Download or copy**; `Ctrl+Shift+E` downloads the Raw JSON right away.

The button is **grey** when nothing is captured yet, **amber** for a partly loaded conversation and **green** for a complete one. Exporting works in all three states.

### Long paste

Choose what happens to a paste of 10,000 or more characters: keep it inline, let ChatGPT attach it, or ask each time. See [Long-Paste Control](#long-paste-control).

### Disk writes

ChatGPT keeps its whole browser state in one record and rewrites all of it, several times a second, while you type. Most of it is a search cache. The script leaves that cache out and saves unsent drafts every 3 seconds. The panel counts keystrokes, saves ChatGPT asked for, and saves actually written. Both parts can be switched off.

The cost: after a reload, chats you opened earlier are found by ChatGPT's server search rather than instantly, and a browser crash can lose up to 3 seconds of an unsent draft. Details and measurements: [docs/storage-writes.md](docs/storage-writes.md).

## Installation

1. Install **[Tampermonkey](https://www.tampermonkey.net/)** (Chrome, Firefox, Edge, Safari) or a compatible userscript manager (Violentmonkey, etc.).
2. Open [`ChatGPT Conversation Exporter.user.js`](ChatGPT%20Conversation%20Exporter.user.js) in this repository and click **Raw**; the userscript manager offers to install it.
   Or create a new script in its dashboard and paste the file's contents.
3. Make sure the script is **enabled**.

To update an existing installation, replace the whole script with the new file. Your settings are kept. Have only one version enabled.

## Usage

Open a conversation, click the round button, and choose a format.

| Format | Filename | Download | Copy |
|--------|----------|:--------:|:----:|
| Raw JSON | `{title}.raw.json` | Yes | — |
| Clean JSON | `{title}.json` | Yes | Yes |
| Markdown | `{title}.md` | Yes | Yes |

## Long-Paste Control

ChatGPT normally converts a single plain-text paste of 10,000 or more UTF-16 characters into a "Pasted text" attachment. The export panel and Tampermonkey menu provide three modes:

| Mode | Behavior |
|------|----------|
| **Keep inline** | Inserts the text into the composer in safe sub-threshold chunks. This is the default. |
| **Attach file** | Leaves ChatGPT's native long-paste behavior unchanged. |
| **Ask me** | Prompts once for each long paste. |

The interception only applies to plain text pasted into ChatGPT's main ProseMirror composer. File-containing clipboard data and ordinary input or textarea fields are left untouched. Clipboard text is not logged, stored, or transmitted by the userscript.

Use the pencil button beside the mode selector to adjust the detected threshold and replay chunk size if ChatGPT changes its boundary. `Alt+Ctrl+V` (or `Alt+Cmd+V`) inverts the current behavior for one paste.

If ChatGPT changes its editor behavior, the userscript probes smaller replay chunks and then the browser's native `insertText` editing command. A successful fallback is remembered for later pastes; **Reset paste calibration** in the Tampermonkey menu restores the defaults.

## Export Format Details

### Raw JSON

The conversation as ChatGPT's server returns it, with system messages and metadata. Long conversations arrive in pages, which are joined into one `messages` list. Useful for archival or programmatic analysis.

### Clean JSON

A simplified structure focused on the visible conversation:

```json
{
  "title": "My Conversation",
  "id": "abc-123",
  "model": "o1",
  "created_at": "2025-06-01T12:00:00.000Z",
  "updated_at": "2025-06-01T12:05:00.000Z",
  "messages": [
    {
      "role": "user",
      "content": "Hello!",
      "timestamp": "2025-06-01T12:00:01.000Z"
    },
    {
      "role": "assistant",
      "thinking": {
        "summary": "Thought for 5 seconds",
        "content": "The user said hello, I should greet them back..."
      },
      "content": "Hi there! How can I help you today?",
      "model": "o1",
      "tokens": 42,
      "timestamp": "2025-06-01T12:00:03.000Z"
    }
  ]
}
```

The `thinking` field is only present when the **Include thinking** toggle is enabled. It contains a `summary` (the display label) and optionally a `content` field with the full chain-of-thought text.

Hidden system messages, empty assistant stubs, and internal citation markers (PUA characters) are stripped automatically.

### Markdown

A human-readable document:

```markdown
# My Conversation

**Model:** o1  
**Created:** 6/1/2025, 12:00:00 PM  
**Updated:** 6/1/2025, 12:05:00 PM  
**Messages:** 4 user · 5 assistant

---

# You

Hello!

---

# ChatGPT *(o1)*

<details>
<summary><b>Thought for 5 seconds</b></summary>

The user said hello, I should greet them back...

</details>

Hi there! How can I help you today?
```

When **Include thinking** is off, the `<details>` block is left out and only a short line such as `*Thought for 5s*` remains.

Code blocks, reasoning/thought content, and citations (as numbered footnotes with links) are all preserved.

## Keyboard Shortcut

| Shortcut | Action |
|----------|--------|
| `Ctrl+Shift+E` | Download Raw JSON for the current conversation |
| `Alt+Ctrl+V` / `Alt+Cmd+V` | Invert the configured long-paste behavior once |

## When something stops working

ChatGPT changes often. **Diagnostics report…** in the Tampermonkey menu (or `__cce__.report()` in the console) prints what each part sees: versions on the page, whether the hooks are in place, requests that were not understood, the last paste failure, and save counts. It contains sizes, names and paths, never conversation or clipboard text.

What earlier changes have taught is written down in [docs/lessons.md](docs/lessons.md).

## Privacy

Nothing is sent anywhere except to chatgpt.com itself. Exporting reuses the login headers ChatGPT sends with its own requests; they are kept in memory only, never logged or stored. Conversation and clipboard text is never logged. If you close a page within 3 seconds of typing, the unsent draft is kept in the browser's `localStorage` until the next ChatGPT page opens.

## Development

The installable file is generated. Edit `src/`, then:

```bash
npm run build    # joins src/ into the .user.js file
npm test         # builds, then runs all tests (needs Node 22+ and Chrome or Edge)
```

There is nothing to install; neither uses any packages.

| Folder | Contents |
|---|---|
| `src/core/` | settings, network hooks, logging. Knows nothing about ChatGPT. |
| `src/chatgpt/` | everything assumed about ChatGPT's site: addresses, payload shapes, selectors, storage names. **If ChatGPT changes, start here.** |
| `src/features/` | `exporter`, `paste`, `storage`. None depends on another. |
| `src/ui/` | panel, button, messages, menu |
| `test/` | `exporter.js` (Node), `paste.html` and `storage.html` (browser) |

A new feature is one object listed in `src/main.js`; the comment there describes its parts.

## Compatibility

| Site | Supported |
|------|:---------:|
| `chatgpt.com` | Yes |
| `chat.openai.com` | Yes |

**Tested with:** Tampermonkey on Chrome. Other Chromium browsers should work the same. Firefox is untested since 3.0.

## License

This project is licensed under the [MIT License](LICENSE).
