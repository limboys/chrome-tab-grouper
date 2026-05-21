const $ = (id) => document.getElementById(id);

const statusEl = $("status");
const groupBtn = $("groupBtn");
const ungroupBtn = $("ungroupBtn");
const settingsToggle = $("settingsToggle");
const settingsPanel = $("settings");
const saveBtn = $("saveBtn");

function showStatus(text, type) {
  statusEl.textContent = text;
  statusEl.className = `status show ${type}`;
}

function hideStatus() {
  statusEl.className = "status";
}

async function loadSettings() {
  const result = await chrome.storage.sync.get("config");
  const config = result.config || {};
  $("baseUrl").value = config.baseUrl || "";
  $("model").value = config.model || "";
  $("apiKey").value = config.apiKey || "";
}

async function saveSettings() {
  const config = {
    baseUrl: $("baseUrl").value.trim() || "https://api.openai.com/v1",
    model: $("model").value.trim() || "gpt-4o-mini",
    apiKey: $("apiKey").value.trim(),
  };
  await chrome.storage.sync.set({ config });
  showStatus("✓ 设置已保存", "success");
  setTimeout(hideStatus, 2000);
}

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
