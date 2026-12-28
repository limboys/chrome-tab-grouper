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
    model: "gpt-6.3-astra",
    apiKeyPlaceholder: "sk-...",
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com",
    model: "claude-opus-5-6",
    apiKeyPlaceholder: "sk-ant-...",
  },
};

const ANTHROPIC_MODELS = [
  "claude-opus-5-6",
  "claude-sonnet-5-6",
  "claude-haiku-5-5",
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-fable-5-2",
  "claude-opus-5",
  "claude-opus-4-8",
  "claude-sonnet-4-6",
  "claude-haiku-4-5-20251001",
];

const OPENAI_FALLBACK_MODELS = [
  "gpt-6.3-astra",
  "gpt-6.2-astra",
  "gpt-6-astra",
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6-sol",
  "gpt-6.1-terra",
  "gpt-6-luna",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.5",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gpt-4o",
  "gpt-4o-mini",
];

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
  if (modelSelect.options.length > 0) {
    modelSelect.value = modelSelect.options[0].value;
  }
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
      .filter((id) => /^gpt/.test(id))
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

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const windowId = activeTab?.windowId;

  chrome.runtime.sendMessage({ action: "groupTabs", windowId }, (response) => {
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

ungroupBtn.addEventListener("click", async () => {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const windowId = activeTab?.windowId;
  chrome.runtime.sendMessage({ action: "ungroupAll", windowId }, (response) => {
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
