# Multi-Provider Support & Model Selector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Anthropic as a first-class provider alongside OpenAI, with a provider toggle in settings, dynamic/preset model dropdown, and separate API call paths for each provider.

**Architecture:** `background.js` gains a `callLLM()` dispatcher that routes to `callOpenAI()` or `callAnthropic()` based on `config.provider`. `popup.html` replaces the model text input with a `<select>` + custom input combo. `popup.js` handles provider switching, model list loading, and save/load of the new `provider` field.

**Tech Stack:** Vanilla JS, Chrome Extension Manifest V3, Chrome Storage Sync API, Fetch API

---

## File Map

| File | Change |
|------|--------|
| `background.js` | Add `callOpenAI()`, `callAnthropic()`, `callLLM()` dispatcher; update `DEFAULT_CONFIG` |
| `popup.html` | Add provider toggle buttons; replace model `<input>` with `<select>` + custom `<input>` + back link; add styles |
| `popup.js` | Provider switch logic; model list loading; load/save updated for new fields |

---

## Task 1: Update DEFAULT_CONFIG and add callLLM dispatcher in background.js

**Files:**
- Modify: `background.js:1-6` (DEFAULT_CONFIG)
- Modify: `background.js:49-76` (classifyTabs fetch block)

- [ ] **Step 1: Update DEFAULT_CONFIG to include `provider`**

In `background.js`, replace lines 1–6:

```js
const DEFAULT_CONFIG = {
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
  apiKey: "",
  language: "zh",
};
```

- [ ] **Step 2: Add callOpenAI() function**

Insert after `DEFAULT_CONFIG` block (before `GROUP_COLORS`):

```js
async function callOpenAI(prompt, config) {
  const baseUrl = config.baseUrl.replace(/\/$/, "");
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      messages: [{ role: "user", content: prompt }],
      temperature: 0.3,
      response_format: { type: "json_object" },
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`API error (${response.status}): ${error}`);
  }

  const data = await response.json();
  const raw = data.choices[0].message.content;
  return raw.replace(/```(?:json)?\s*/g, "").replace(/```/g, "").trim();
}
```

- [ ] **Step 3: Add callAnthropic() function**

Insert directly after `callOpenAI()`:

```js
async function callAnthropic(prompt, config) {
  const baseUrl = config.baseUrl.replace(/\/$/, "");
  const response = await fetch(`${baseUrl}/v1/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: 1024,
      system: "You must respond with valid JSON only. No explanation, no markdown fences.",
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`API error (${response.status}): ${error}`);
  }

  const data = await response.json();
  const raw = data.content[0].text;
  return raw.replace(/```(?:json)?\s*/g, "").replace(/```/g, "").trim();
}
```

- [ ] **Step 4: Add callLLM() dispatcher**

Insert directly after `callAnthropic()`:

```js
async function callLLM(prompt, config) {
  if (config.provider === "anthropic") {
    return callAnthropic(prompt, config);
  }
  return callOpenAI(prompt, config);
}
```

- [ ] **Step 5: Commit**

```bash
cd /Users/wepie/chrome-tab-grouper
git add background.js
git commit -m "feat: add callOpenAI/callAnthropic/callLLM dispatcher"
```

---

## Task 2: Refactor classifyTabs() and classifyPendingTabs() to use callLLM()

**Files:**
- Modify: `background.js` — `classifyTabs()` and `classifyPendingTabs()`

- [ ] **Step 1: Replace the fetch block in classifyTabs()**

Find this block in `classifyTabs()` (currently the entire body after `const prompt = buildPrompt(tabs)`):

```js
  const baseUrl = config.baseUrl.replace(/\/$/, "");
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      messages: [{ role: "user", content: prompt }],
      temperature: 0.3,
      response_format: { type: "json_object" },
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`API error (${response.status}): ${error}`);
  }

  const data = await response.json();
  const raw = data.choices[0].message.content;
  const content = raw.replace(/```(?:json)?\s*/g, "").replace(/```/g, "").trim();
  return JSON.parse(content);
```

Replace with:

```js
  const content = await callLLM(prompt, config);
  return JSON.parse(content);
```

- [ ] **Step 2: Replace the fetch block in classifyPendingTabs()**

Find this block inside the `try {}` of `classifyPendingTabs()`:

```js
    const baseUrl = config.baseUrl.replace(/\/$/, "");
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.3,
        response_format: { type: "json_object" },
      }),
    });

    if (!response.ok) return;

    const data = await response.json();
    const raw = data.choices[0].message.content;
    const content = raw.replace(/```(?:json)?\s*/g, "").replace(/```/g, "").trim();
    const result = JSON.parse(content);
```

Replace with:

```js
    let content;
    try {
      content = await callLLM(prompt, config);
    } catch {
      return;
    }
    const result = JSON.parse(content);
```

- [ ] **Step 3: Verify background.js loads without syntax errors**

Load the extension in Chrome (`chrome://extensions` → reload), open DevTools → background service worker → confirm no errors in console.

- [ ] **Step 4: Commit**

```bash
cd /Users/wepie/chrome-tab-grouper
git add background.js
git commit -m "refactor: use callLLM() in classifyTabs and classifyPendingTabs"
```

---

## Task 3: Add provider toggle + model dropdown to popup.html

**Files:**
- Modify: `popup.html`

- [ ] **Step 1: Add styles for provider toggle and model dropdown**

Inside the `<style>` block, append before the closing `</style>`:

```css
    .provider-toggle {
      display: flex;
      gap: 6px;
      margin-bottom: 10px;
    }
    .provider-btn {
      flex: 1;
      padding: 7px 0;
      border: 1px solid #3d3d5c;
      border-radius: 6px;
      background: #2d2d44;
      color: #888;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition: all 0.2s;
    }
    .provider-btn:hover { color: #ccc; border-color: #555; }
    .provider-btn.active {
      background: #3d3d5c;
      color: #fff;
      border-color: #667eea;
    }
    .field select {
      width: 100%;
      padding: 8px 10px;
      border: 1px solid #3d3d5c;
      border-radius: 6px;
      background: #2d2d44;
      color: #e0e0e0;
      font-size: 13px;
      outline: none;
      transition: border-color 0.2s;
      cursor: pointer;
      appearance: none;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%23888'/%3E%3C/svg%3E");
      background-repeat: no-repeat;
      background-position: right 10px center;
    }
    .field select:focus { border-color: #667eea; }
    .field select option { background: #2d2d44; }
    .back-to-list {
      font-size: 11px;
      color: #667eea;
      cursor: pointer;
      margin-top: 4px;
      display: none;
    }
    .back-to-list:hover { text-decoration: underline; }
    .back-to-list.show { display: block; }
```

- [ ] **Step 2: Replace the settings HTML block**

Find and replace the entire `<div class="settings" id="settings">` block:

```html
  <div class="settings" id="settings">
    <div class="provider-toggle">
      <button class="provider-btn active" id="providerOpenai">OpenAI</button>
      <button class="provider-btn" id="providerAnthropic">Anthropic</button>
    </div>
    <div class="field">
      <label>Base URL</label>
      <input type="text" id="baseUrl" placeholder="https://api.openai.com/v1">
    </div>
    <div class="field">
      <label>Model</label>
      <select id="modelSelect"></select>
      <input type="text" id="modelCustom" placeholder="输入自定义 model 名称" style="display:none; width:100%; padding:8px 10px; border:1px solid #3d3d5c; border-radius:6px; background:#2d2d44; color:#e0e0e0; font-size:13px; outline:none; margin-top:0;">
      <span class="back-to-list" id="backToList">↩ 返回列表</span>
    </div>
    <div class="field">
      <label>API Key</label>
      <input type="password" id="apiKey" placeholder="sk-...">
    </div>
    <button class="btn btn-secondary" id="saveBtn">保存设置</button>
    <div class="save-hint">设置会自动同步到 Chrome 账号</div>
  </div>
```

- [ ] **Step 3: Commit**

```bash
cd /Users/wepie/chrome-tab-grouper
git add popup.html
git commit -m "feat: add provider toggle and model dropdown to popup.html"
```

---

## Task 4: Implement popup.js — provider switching and model loading

**Files:**
- Modify: `popup.js`

- [ ] **Step 1: Replace entire popup.js with updated version**

```js
const $ = (id) => document.getElementById(id);

const statusEl = $("status");
const groupBtn = $("groupBtn");
const ungroupBtn = $("ungroupBtn");
const settingsToggle = $("settingsToggle");
const settingsPanel = $("settings");
const saveBtn = $("saveBtn");
const providerOpenaiBtn = $("providerOpenai");
const providerAnthropicBtn = $("providerAnthropic");
const modelSelect = $("modelSelect");
const modelCustom = $("modelCustom");
const backToList = $("backToList");
const apiKeyInput = $("apiKey");
const baseUrlInput = $("baseUrl");

const PROVIDER_DEFAULTS = {
  openai: {
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    apiKeyPlaceholder: "sk-...",
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com",
    model: "claude-sonnet-4-6",
    apiKeyPlaceholder: "sk-ant-...",
  },
};

const ANTHROPIC_MODELS = [
  "claude-opus-4-7",
  "claude-sonnet-4-6",
  "claude-haiku-4-5-20251001",
  "claude-opus-4-5",
  "claude-sonnet-4-5",
];

const OPENAI_FALLBACK_MODELS = ["gpt-4o", "gpt-4o-mini", "gpt-4-turbo"];

let activeProvider = "openai";
let isCustomMode = false;

function showStatus(text, type) {
  statusEl.textContent = text;
  statusEl.className = `status show ${type}`;
}

function hideStatus() {
  statusEl.className = "status";
}

function populateSelect(models, selectedModel) {
  modelSelect.innerHTML = "";
  for (const m of models) {
    const opt = document.createElement("option");
    opt.value = m;
    opt.textContent = m;
    modelSelect.appendChild(opt);
  }
  const customOpt = document.createElement("option");
  customOpt.value = "__custom__";
  customOpt.textContent = "自定义...";
  modelSelect.appendChild(customOpt);

  if (selectedModel) {
    const match = [...modelSelect.options].find((o) => o.value === selectedModel);
    if (match) {
      modelSelect.value = selectedModel;
    } else {
      enterCustomMode(selectedModel);
    }
  }
}

function enterCustomMode(value = "") {
  isCustomMode = true;
  modelSelect.style.display = "none";
  modelCustom.style.display = "block";
  backToList.classList.add("show");
  modelCustom.value = value;
  modelCustom.focus();
}

function exitCustomMode() {
  isCustomMode = false;
  modelSelect.style.display = "block";
  modelCustom.style.display = "none";
  backToList.classList.remove("show");
  modelSelect.value = modelSelect.options[0]?.value || "";
}

async function loadModels(provider, selectedModel) {
  if (provider === "anthropic") {
    populateSelect(ANTHROPIC_MODELS, selectedModel);
    return;
  }

  const baseUrl = baseUrlInput.value.trim() || PROVIDER_DEFAULTS.openai.baseUrl;
  const apiKey = apiKeyInput.value.trim();

  modelSelect.innerHTML = "";
  const loadingOpt = document.createElement("option");
  loadingOpt.textContent = "加载中...";
  loadingOpt.disabled = true;
  modelSelect.appendChild(loadingOpt);

  try {
    const response = await fetch(`${baseUrl.replace(/\/$/, "")}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    if (!response.ok) throw new Error("fetch failed");

    const data = await response.json();
    const models = data.data
      .map((m) => m.id)
      .filter((id) => id.includes("gpt"))
      .sort();

    populateSelect(models.length > 0 ? models : OPENAI_FALLBACK_MODELS, selectedModel);
  } catch {
    populateSelect(OPENAI_FALLBACK_MODELS, selectedModel);
  }
}

function setProvider(provider, opts = {}) {
  activeProvider = provider;

  providerOpenaiBtn.classList.toggle("active", provider === "openai");
  providerAnthropicBtn.classList.toggle("active", provider === "anthropic");

  const defaults = PROVIDER_DEFAULTS[provider];
  const otherDefaults = PROVIDER_DEFAULTS[provider === "openai" ? "anthropic" : "openai"];

  const currentUrl = baseUrlInput.value.trim();
  if (!currentUrl || currentUrl === otherDefaults.baseUrl) {
    baseUrlInput.value = defaults.baseUrl;
  }

  apiKeyInput.placeholder = defaults.apiKeyPlaceholder;

  exitCustomMode();
  loadModels(provider, opts.selectedModel);
}

async function loadSettings() {
  const result = await chrome.storage.sync.get("config");
  const config = result.config || {};

  const provider = config.provider || "openai";
  baseUrlInput.value = config.baseUrl || "";
  apiKeyInput.value = config.apiKey || "";

  setProvider(provider, { selectedModel: config.model });
}

async function saveSettings() {
  const model = isCustomMode
    ? modelCustom.value.trim()
    : modelSelect.value === "__custom__"
    ? modelCustom.value.trim()
    : modelSelect.value;

  const defaults = PROVIDER_DEFAULTS[activeProvider];

  const config = {
    provider: activeProvider,
    baseUrl: baseUrlInput.value.trim() || defaults.baseUrl,
    model: model || defaults.model,
    apiKey: apiKeyInput.value.trim(),
  };

  await chrome.storage.sync.set({ config });
  showStatus("✓ 设置已保存", "success");
  setTimeout(hideStatus, 2000);
}

providerOpenaiBtn.addEventListener("click", () => setProvider("openai"));
providerAnthropicBtn.addEventListener("click", () => setProvider("anthropic"));

modelSelect.addEventListener("change", () => {
  if (modelSelect.value === "__custom__") {
    enterCustomMode();
  }
});

backToList.addEventListener("click", exitCustomMode);

groupBtn.addEventListener("click", async () => {
  groupBtn.disabled = true;
  showStatus("⏳ 正在分析标签页...", "loading");

  chrome.runtime.sendMessage({ action: "groupTabs" }, (response) => {
    groupBtn.disabled = false;
    if (response.success) {
      showStatus(
        `✓ 已将 ${response.tabCount} 个标签页分为 ${response.groupCount} 组`,
        "success"
      );
    } else if (response.error === "NO_API_KEY") {
      showStatus("⚠️ 请先配置 API Key", "error");
      settingsPanel.classList.add("show");
    } else if (response.error === "NO_TABS") {
      showStatus("没有可分组的标签页", "error");
    } else {
      showStatus(`✗ ${response.error}`, "error");
    }
  });
});

ungroupBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ action: "ungroupAll" }, (response) => {
    if (response.success) {
      showStatus("✓ 已取消所有分组", "success");
      setTimeout(hideStatus, 2000);
    }
  });
});

settingsToggle.addEventListener("click", () => {
  settingsPanel.classList.toggle("show");
});

saveBtn.addEventListener("click", saveSettings);

loadSettings();
```

- [ ] **Step 2: Commit**

```bash
cd /Users/wepie/chrome-tab-grouper
git add popup.js
git commit -m "feat: implement provider switching and model dropdown in popup.js"
```

---

## Task 5: Manual end-to-end verification

**Files:** None (verification only)

- [ ] **Step 1: Load extension in Chrome**

Go to `chrome://extensions`, enable Developer mode, click "Load unpacked", select `/Users/wepie/chrome-tab-grouper`. If already loaded, click the reload icon.

- [ ] **Step 2: Verify OpenAI flow**

1. Click the extension icon → open settings (⚙️ 设置)
2. Confirm "OpenAI" button is highlighted, Base URL shows `https://api.openai.com/v1`
3. Confirm model dropdown shows "加载中..." briefly then fallback list (or live list if API key is set)
4. Select "自定义..." — confirm custom input appears and "↩ 返回列表" shows
5. Type a model name, click "↩ 返回列表" — confirm dropdown reappears
6. Save settings, reopen popup — confirm all fields restore correctly

- [ ] **Step 3: Verify Anthropic flow**

1. Click "Anthropic" — confirm highlight, Base URL changes to `https://api.anthropic.com`
2. Confirm model dropdown immediately shows preset list (no loading state)
3. Save with a fake key, reopen — confirm "Anthropic" still selected and all fields restored
4. If a real Anthropic API key is available: run "智能分组标签页" and confirm success (check background service worker in DevTools for the `/v1/messages` call)

- [ ] **Step 4: Verify custom Base URL is preserved on provider switch**

1. Set Base URL to `https://my-proxy.example.com`, switch provider — confirm URL is not overwritten

- [ ] **Step 5: Verify custom model persists across popup reopen**

1. Select "自定义...", type `gpt-4o-2024-11-20`, save, close and reopen popup
2. Confirm custom input mode is active with `gpt-4o-2024-11-20` filled in

---

## Spec Coverage

| Spec Requirement | Task |
|-----------------|------|
| Provider selector (OpenAI / Anthropic toggle) | Task 3, 4 |
| Base URL auto-fill, custom URL preserved | Task 4 |
| OpenAI model dynamic fetch | Task 4 |
| Anthropic preset model list | Task 4 |
| "自定义..." + custom input + "↩ 返回列表" | Task 3, 4 |
| Save/load `provider` field | Task 4 |
| Saved custom model restores to input mode | Task 4 |
| callOpenAI() — Bearer + /chat/completions | Task 1 |
| callAnthropic() — x-api-key + /v1/messages + system prompt | Task 1 |
| callLLM() dispatcher | Task 1 |
| classifyTabs() uses callLLM() | Task 2 |
| classifyPendingTabs() uses callLLM() | Task 2 |
| OpenAI fetch fallback to hardcoded list | Task 4 |
| API Key placeholder changes per provider | Task 4 |
