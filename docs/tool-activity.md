# Tool activity

Bot replies in the web app and the Electron desktop app can show a small card listing the
tools the bot called during the run.

## Behavior

- Off by default, so chats stay clean. **Settings → General → Chat → Show tool activity and thinking** turns it on. Nothing stored counts as off; only a saved "on" shows the cards.
- The choice is stored in the browser's local storage (`rakazo.showToolActivity`), so it
  applies to that browser or desktop install only. It is not saved to the account and does
  not sync between devices.
- While a run is live, thinking text and tool steps share one rotating ring collapsed to
  five lines by default. Clicking the ring expands it to twenty lines (scrollable if lines
  wrap further); clicking again collapses it back to five lines. A long thinking sentence
  wraps inside that window; older lines drop off as new thinking or tool steps arrive, so a
  long run does not fill the chat. Reasoning is live-only and is not stored when the run
  finishes.
- A live tools-only message is that ring, not a chat bubble. Once the reply has text, the
  same ring sits with the text instead of a stack of thinking rows.
- When the run finishes, the tool card folds to one line with the tool count and duration.
  Expanding it lists every step. Thinking text is already gone.
- With the setting off, tool calls are hidden and only the bot's written reply shows.

The setting only changes what the client renders. The thread events, stored messages, and
API responses are the same with it on or off.

## Platform scope

| Surface          | Status                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------------- |
| Web              | Supported                                                                                                  |
| Electron desktop | Supported (hosts the web UI, stores the choice in its own local storage)                                   |
| Expo mobile      | Not included. Mobile keeps hiding tool activity, which is the previous behavior, so nothing changes there. |

## Tests

- Unit tests: `apps/web/src/components/messages/ToolActivityDisclosure.test.tsx`,
  `apps/web/src/lib/chat/tool-activity-preference.test.ts`,
  `apps/web/src/lib/chat/tool-activity-view.test.ts`, and
  `apps/web/src/pages/settings/AccountSettingsOverlay.test.tsx`.
- UI E2E with fake data and screenshots:
  [tool-activity.spec.ts](../apps/web/e2e/chat/tool-activity.spec.ts) checks live and finished
  runs with tool activity enabled at desktop and mobile widths. A separate desktop-width test
  checks that tool activity is hidden by default and appears after turning the setting on.
