const DEFAULT_CONFIG = {
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
  apiKey: "",
  language: "zh",
};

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

async function callLLM(prompt, config) {
  if (config.provider === "anthropic") {
    return callAnthropic(prompt, config);
  }
  return callOpenAI(prompt, config);
}

const GROUP_COLORS = [
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
];

async function getConfig() {
  const result = await chrome.storage.sync.get("config");
  return { ...DEFAULT_CONFIG, ...result.config };
}

function buildPrompt(tabs) {
  const tabList = tabs
    .map((t, i) => `${i + 1}. title: "${t.title}" | url: ${t.url}`)
    .join("\n");

  return `You are a browser tab organizer. Group the following tabs with FINE granularity.

Core rules:
1. SAME DOMAIN = SAME GROUP: Tabs from the same website (e.g. github.com, youtube.com) MUST be in the same group.
2. DIFFERENT DOMAINS can be merged into one group ONLY if they are strongly related (e.g. a Stack Overflow question about React + the React docs page = same group).
3. If tabs from different domains have no clear topical relationship, they MUST be in separate groups.
4. Prefer MORE groups with FEWER tabs over fewer groups with many tabs. Fine-grained is better.
5. Group name should reflect the specific site or topic (e.g. "GitHub", "YouTube", "React文档", "ChatGPT") — NOT generic categories like "开发" or "社交媒体".
6. Every tab must belong to exactly one group.
7. Return ONLY valid JSON, no explanation.

Tabs:
${tabList}

Return JSON format:
{"groups": [{"name": "group name", "tabs": [1, 2, 3]}]}

The tab numbers correspond to the list above (1-indexed).`;
}

async function classifyTabs(tabs, config) {
  const prompt = buildPrompt(tabs);

  const content = await callLLM(prompt, config);
  return JSON.parse(content);
}

async function groupTabs() {
  const config = await getConfig();

  if (!config.apiKey) {
    throw new Error("NO_API_KEY");
  }

  const tabs = await chrome.tabs.query({ currentWindow: true });
  const validTabs = tabs.filter(
    (t) => t.url && !t.url.startsWith("chrome://") && !t.url.startsWith("chrome-extension://")
  );

  if (validTabs.length === 0) {
    throw new Error("NO_TABS");
  }

  const existingGroups = await chrome.tabGroups.query({ windowId: chrome.windows.WINDOW_ID_CURRENT });
  for (const group of existingGroups) {
    const groupTabs = validTabs.filter((t) => t.groupId === group.id);
    for (const tab of groupTabs) {
      await chrome.tabs.ungroup(tab.id);
    }
  }

  const result = await classifyTabs(validTabs, config);

  let colorIndex = 0;
  for (const group of result.groups) {
    const tabIds = group.tabs
      .map((idx) => validTabs[idx - 1]?.id)
      .filter(Boolean);

    if (tabIds.length === 0) continue;

    const groupId = await chrome.tabs.group({ tabIds });
    await chrome.tabGroups.update(groupId, {
      title: group.name,
      color: GROUP_COLORS[colorIndex % GROUP_COLORS.length],
      collapsed: false,
    });
    colorIndex++;
  }

  return { groupCount: result.groups.length, tabCount: validTabs.length };
}

// --- Auto-group new tabs ---

function getDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

let autoGroupTimer = null;
const pendingTabs = new Set();

async function autoGroupTab(tabId) {
  const config = await getConfig();
  if (!config.apiKey) return;

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return;
  }

  if (!tab.url || tab.url.startsWith("chrome://") || tab.url.startsWith("chrome-extension://")) {
    return;
  }

  if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) return;

  const domain = getDomain(tab.url);
  if (!domain) return;

  // Try to find an existing group with the same domain
  const allTabs = await chrome.tabs.query({ currentWindow: true });
  for (const other of allTabs) {
    if (other.id === tabId) continue;
    if (other.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) continue;
    if (getDomain(other.url) === domain) {
      await chrome.tabs.group({ tabIds: [tabId], groupId: other.groupId });
      return;
    }
  }

  // No existing group matches — batch with other pending tabs then ask LLM
  pendingTabs.add(tabId);
  if (autoGroupTimer) clearTimeout(autoGroupTimer);
  autoGroupTimer = setTimeout(() => classifyPendingTabs(), 3000);
}

async function classifyPendingTabs() {
  const config = await getConfig();
  if (!config.apiKey) return;

  const tabIds = [...pendingTabs];
  pendingTabs.clear();
  autoGroupTimer = null;

  const tabs = [];
  for (const id of tabIds) {
    try {
      const t = await chrome.tabs.get(id);
      if (t.url && !t.url.startsWith("chrome://") && t.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) {
        tabs.push(t);
      }
    } catch {}
  }
  if (tabs.length === 0) return;

  // Gather existing groups for context
  const existingGroups = await chrome.tabGroups.query({ windowId: chrome.windows.WINDOW_ID_CURRENT });
  const groupCtx = existingGroups.map((g) => `[${g.id}] "${g.title}"`).join(", ");

  const tabList = tabs
    .map((t, i) => `${i + 1}. title: "${t.title}" | url: ${t.url}`)
    .join("\n");

  const prompt = `You are a browser tab organizer. I have new tabs that need to be placed into groups.

Existing groups: ${groupCtx || "none"}

New tabs to classify:
${tabList}

Rules:
1. If a new tab belongs to the same domain or is strongly related to an existing group, assign it to that group (use the group id).
2. If new tabs belong together but don't fit any existing group, create a new group with a specific name.
3. Group name should be specific (site name or topic), not generic.
4. Return ONLY valid JSON.

Return JSON format:
{"assignments": [{"tabs": [1, 2], "existingGroupId": 123}], "newGroups": [{"name": "group name", "tabs": [3]}]}

Use "assignments" for existing groups, "newGroups" for new groups. Tab numbers are 1-indexed from the list above.`;

  try {
    let content;
    try {
      content = await callLLM(prompt, config);
    } catch {
      return;
    }
    const result = JSON.parse(content);

    if (result.assignments) {
      for (const a of result.assignments) {
        const ids = a.tabs.map((idx) => tabs[idx - 1]?.id).filter(Boolean);
        if (ids.length > 0 && a.existingGroupId) {
          try {
            await chrome.tabs.group({ tabIds: ids, groupId: a.existingGroupId });
          } catch {}
        }
      }
    }

    if (result.newGroups) {
      let colorIndex = Math.floor(Math.random() * GROUP_COLORS.length);
      for (const g of result.newGroups) {
        const ids = g.tabs.map((idx) => tabs[idx - 1]?.id).filter(Boolean);
        if (ids.length === 0) continue;
        const groupId = await chrome.tabs.group({ tabIds: ids });
        await chrome.tabGroups.update(groupId, {
          title: g.name,
          color: GROUP_COLORS[colorIndex % GROUP_COLORS.length],
          collapsed: false,
        });
        colorIndex++;
      }
    }
  } catch {}
}

// Track previous URLs to detect navigation
const tabUrlMap = new Map();

// Initialize URL map on startup
chrome.tabs.query({}).then((tabs) => {
  for (const tab of tabs) {
    if (tab.url) tabUrlMap.set(tab.id, tab.url);
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === "complete" && tab.url) {
    if (tab.url.startsWith("chrome://") || tab.url.startsWith("chrome-extension://")) {
      tabUrlMap.set(tabId, tab.url);
      return;
    }

    const prevUrl = tabUrlMap.get(tabId);
    const currDomain = getDomain(tab.url);
    const prevDomain = prevUrl ? getDomain(prevUrl) : null;
    tabUrlMap.set(tabId, tab.url);

    if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
      // Tab is in a group — check if domain changed
      if (prevDomain && currDomain && prevDomain !== currDomain) {
        // Domain changed, re-evaluate
        chrome.tabs.ungroup(tabId).then(() => autoGroupTab(tabId)).catch(() => {});
      } else if (!prevDomain && currDomain) {
        // No previous record — compare with other tabs in same group
        chrome.tabs.query({ currentWindow: true }).then((allTabs) => {
          const siblings = allTabs.filter(
            (t) => t.groupId === tab.groupId && t.id !== tabId
          );
          const siblingDomains = new Set(
            siblings.map((t) => getDomain(t.url)).filter(Boolean)
          );
          if (siblingDomains.size > 0 && !siblingDomains.has(currDomain)) {
            chrome.tabs.ungroup(tabId).then(() => autoGroupTab(tabId)).catch(() => {});
          }
        });
      }
    } else {
      autoGroupTab(tabId);
    }
  }
});

// Tab attached to a window (dragged in from another window)
chrome.tabs.onAttached.addListener((tabId) => {
  setTimeout(() => autoGroupTab(tabId), 500);
});

// Tab created (covers new tabs and drag-to-new-window scenarios)
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.url && tab.url !== "chrome://newtab/") {
    setTimeout(() => autoGroupTab(tab.id), 1000);
  }
});

// Clean up URL map when tab is closed
chrome.tabs.onRemoved.addListener((tabId) => {
  tabUrlMap.delete(tabId);
});

// --- Message handler ---

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === "groupTabs") {
    groupTabs()
      .then((result) => sendResponse({ success: true, ...result }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === "ungroupAll") {
    chrome.tabs.query({ currentWindow: true }).then(async (tabs) => {
      for (const tab of tabs) {
        if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
          await chrome.tabs.ungroup(tab.id);
        }
      }
      sendResponse({ success: true });
    });
    return true;
  }
});
