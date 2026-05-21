# Multi-Provider Support & Model Selector Design

**Date:** 2026-05-21  
**Scope:** Add Anthropic provider + dropdown model selector to chrome-tab-grouper

---

## Problem

The extension currently only supports OpenAI-compatible APIs. Users who want to use Anthropic Claude models must manually configure everything and the extension will silently fail because the request format is entirely different.

---

## Solution

Add a **Provider selector** (OpenAI / Anthropic) to the settings panel. Each provider has its own API call path, default Base URL, model list, and auth header format. The Model field becomes a dropdown with dynamic fetching (OpenAI) or a hardcoded preset list (Anthropic), plus a "Custom..." escape hatch.

---

## Architecture

### Config Schema

```js
const DEFAULT_CONFIG = {
  provider: "openai",           // "openai" | "anthropic"
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
  apiKey: "",
  language: "zh",
};
```

`provider` is stored alongside existing fields in `chrome.storage.sync` under the `config` key. No migration needed — missing `provider` defaults to `"openai"`.

### Provider Defaults

| Provider  | Default Base URL                    | Auth Header                         | Chat Endpoint         |
|-----------|-------------------------------------|-------------------------------------|-----------------------|
| openai    | `https://api.openai.com/v1`         | `Authorization: Bearer {apiKey}`    | `POST /chat/completions` |
| anthropic | `https://api.anthropic.com`         | `x-api-key: {apiKey}` + `anthropic-version: 2023-06-01` | `POST /v1/messages` |

---

## UI Design (popup.html / popup.js)

### Settings Panel Layout

```
Provider:  [ OpenAI ]  [ Anthropic ]   ← toggle buttons, active one highlighted

Base URL:  [_______________________________]  ← auto-filled on provider switch
Model:     [▼  gpt-4o-mini              ]  ← <select> with dynamic options
                                             last option always: "自定义..."
API Key:   [********************************]  ← placeholder changes per provider

           [  保存设置  ]
```

### Provider Switch Behavior

When user clicks a provider button:
1. Highlight the clicked button, remove highlight from the other.
2. Auto-fill Base URL **only if** the current value is empty or equals the other provider's default URL. User-customized URLs are never overwritten.
3. Clear and reload the model dropdown for the new provider.
4. Update the API Key placeholder: `sk-...` (OpenAI) vs `sk-ant-...` (Anthropic).

### Model Dropdown State Machine

```
idle
 └─ user opens dropdown / settings panel opens
      ├─ provider = openai  → fetch GET {baseUrl}/models
      │    ├─ success → filter ids containing "gpt", sort, populate <select>
      │    └─ error   → fallback list: [gpt-4o, gpt-4o-mini, gpt-4-turbo]
      └─ provider = anthropic → immediately populate preset list (no fetch)

Any state: last option = "自定义..."
  └─ user selects "自定义..." → hide <select>, show <input type="text"> + "↩ 返回列表" link
  └─ user clicks "↩ 返回列表" → hide <input> + link, show <select> (reset to first option)
```

### Anthropic Preset Model List (hardcoded)

```
claude-opus-4-7
claude-sonnet-4-6
claude-haiku-4-5-20251001
claude-opus-4-5
claude-sonnet-4-5
```

### Load Saved Settings

On popup open:
1. Restore provider button highlight.
2. Fill `baseUrl`, `apiKey`.
3. For model: search the dropdown list for a matching option.
   - Found → select it.
   - Not found → switch to custom input mode, fill the saved value.

### Save Settings

```js
const config = {
  provider: activeProvider,
  baseUrl: baseUrlInput.value.trim() || providerDefaults[activeProvider].baseUrl,
  model: isCustomMode ? customInput.value.trim() : selectEl.value,
  apiKey: apiKeyInput.value.trim(),
};
```

---

## background.js Changes

### callLLM() dispatcher

```js
async function callLLM(prompt, config) {
  if (config.provider === "anthropic") {
    return callAnthropic(prompt, config);
  }
  return callOpenAI(prompt, config);
}
```

**OpenAI path** (existing logic, unchanged):
```
POST {baseUrl}/chat/completions
Authorization: Bearer {apiKey}
body: { model, messages, temperature: 0.3, response_format: { type: "json_object" } }
parse: data.choices[0].message.content
```

**Anthropic path** (new):
```
POST {baseUrl}/v1/messages
x-api-key: {apiKey}
anthropic-version: 2023-06-01
body: {
  model,
  max_tokens: 1024,
  system: "You must respond with valid JSON only. No explanation, no markdown.",
  messages: [{ role: "user", content: prompt }]
}
parse: data.content[0].text
```

The same `callLLM()` abstraction replaces direct fetch calls in both `classifyTabs()` and `classifyPendingTabs()`.

### Unchanged

- Message handler (`chrome.runtime.onMessage`)
- Tab event listeners (`onUpdated`, `onCreated`, `onAttached`, `onRemoved`)
- Auto-group batching logic (3-second debounce)
- Domain-match shortcut (no LLM call for same-domain tabs)
- Group color assignment
- Error types (`NO_API_KEY`, `NO_TABS`)

---

## Files Changed

| File | Change |
|------|--------|
| `popup.html` | Add provider toggle buttons; replace model `<input>` with `<select>` + custom `<input>`; update styles |
| `popup.js` | Provider switch logic; model dropdown fetch/populate; load/save updates |
| `background.js` | Add `callOpenAI()` + `callAnthropic()` + `callLLM()` dispatcher; update `DEFAULT_CONFIG` |

No new files. No changes to `manifest.json` or icons.

---

## Error Handling

- OpenAI model fetch failure → silent fallback to hardcoded list, no error shown to user
- Anthropic API error → existing `showStatus("✗ ...", "error")` path handles it
- Empty model after save → default to provider's default model

---

## Testing Checklist

- [ ] OpenAI: save settings, group tabs, verify API call uses Bearer + /chat/completions
- [ ] Anthropic: save settings, group tabs, verify API call uses x-api-key + /v1/messages
- [ ] Provider switch overwrites default Base URL but not custom URL
- [ ] Model dropdown: OpenAI fetches list on open; Anthropic shows preset immediately
- [ ] "自定义..." option: shows input, saves custom value, restores correctly on reload
- [ ] Saved custom model restores to custom input mode (not dropdown) on popup reopen
- [ ] Auto-group (new tab) uses correct provider path
