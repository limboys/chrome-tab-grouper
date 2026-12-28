const DEFAULT_CONFIG = {
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-6.3-astra",
  apiKey: "",
  language: "zh",
};

async function callOpenAI(prompt, config) {
  const baseUrl = config.baseUrl.replace(/\/$/, "");
  const response = await fetch(`${baseUrl}/responses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      input: prompt,
      text: { format: { type: "json_object" } },
      store: false,
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`API error (${response.status}): ${error}`);
  }

  const data = await response.json();
  if (data.status === "failed") {
    throw new Error(`API error: ${data.error?.message || "response failed"}`);
  }
  const raw = (data.output || [])
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content || [])
    .filter((part) => part.type === "output_text")
    .map((part) => part.text)
    .join("");

  if (!raw) {
    throw new Error("API error: empty response");
  }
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
      "anthropic-dangerous-direct-browser-access": "true",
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
  const raw = (data.content || [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("");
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

function normalizeGroupName(name) {
  return String(name || "").trim().toLowerCase();
}

function findExistingGroup(groups, name) {
  const key = normalizeGroupName(name);
  if (!key) return null;
  return groups.find((g) => normalizeGroupName(g.title) === key) || null;
}

function buildPrompt(tabs, existingGroups) {
  const tabList = tabs
    .map((t, i) => `${i + 1}. title: "${t.title}" | url: ${t.url}`)
    .join("\n");
  const groupList = existingGroups.length
    ? existingGroups.map((g) => `- "${g.title}"`).join("\n")
    : "none";

  return `You are a browser tab organizer. Classify the tabs below into fine-grained groups.

Existing groups in this window:
${groupList}

Output format (JSON only, no explanation):
{"groups": [{"name": "<group name>", "tabs": [1, 2, 3]}]}

Rules:
- Same domain → same group, no exceptions.
- Different domains → same group only if strongly topically related (e.g. a SO answer + the library's docs page).
- Prefer more groups with fewer tabs. Fine-grained beats broad.
- Every tab belongs to exactly one group.
- If a group fits an existing group, reuse its exact name.
- Group names: use the site name or specific topic. Match the language of the page title (中文 for Chinese pages, English for English pages). Never use generic labels like "开发", "工具", "社交".

Tabs (1-indexed):
${tabList}`;
}

async function classifyTabs(tabs, existingGroups, config) {
  const prompt = buildPrompt(tabs, existingGroups);

  const content = await callLLM(prompt, config);
  return JSON.parse(content);
}

async function resolveWindowId(message, sender) {
  if (typeof message?.windowId === "number") return message.windowId;
  if (typeof sender?.tab?.windowId === "number") return sender.tab.windowId;
  try {
    const win = await chrome.windows.getLastFocused();
    return win?.id ?? null;
  } catch {
    return null;
  }
}

function groupTabs(windowId) {
  return runExclusive(() => groupTabsNow(windowId));
}

async function groupTabsNow(windowId) {
  const config = await getConfig();

  if (!config.apiKey) {
    throw new Error("NO_API_KEY");
  }

  if (windowId == null) {
    throw new Error("NO_WINDOW");
  }

  const tabs = await chrome.tabs.query({ windowId });
  const validTabs = tabs.filter(
    (t) =>
      t.url &&
      !t.url.startsWith("chrome://") &&
      !t.url.startsWith("chrome-extension://") &&
      !t.url.startsWith("edge://")
  );

  if (validTabs.length === 0) {
    throw new Error("NO_TABS");
  }

  // Keep existing groups in this window so the model can reuse them instead of
  // creating duplicate groups with the same name.
  const existingGroups = await chrome.tabGroups.query({ windowId });

  const result = await classifyTabs(validTabs, existingGroups, config);

  const usedColors = new Set(existingGroups.map((g) => g.color));
  let colorIndex = 0;

  // Collapse duplicate names within the same model response (e.g. two entries
  // both called "Beta") into a single group.
  const mergedGroups = [];
  for (const group of result.groups || []) {
    const key = normalizeGroupName(group.name);
    const existing = key && mergedGroups.find((g) => normalizeGroupName(g.name) === key);
    if (existing) {
      existing.tabs = [...(existing.tabs || []), ...(group.tabs || [])];
    } else {
      mergedGroups.push({ name: group.name, tabs: [...(group.tabs || [])] });
    }
  }

  // Resolve the final tab -> target group mapping first, then move tabs in one
  // pass. Ungrouping everything up front would make existing groups vanish
  // (Chrome deletes a group when its last tab leaves), so nothing would be
  // left to reuse.
  const plans = [];
  for (const group of mergedGroups) {
    const tabIds = [...new Set(group.tabs)]
      .map((idx) => validTabs[idx - 1]?.id)
      .filter(Boolean);
    if (tabIds.length === 0) continue;

    const existing = findExistingGroup(existingGroups, group.name);
    let groupId = null;
    if (existing) {
      const stillExists = await chrome.tabGroups.get(existing.id).catch(() => null);
      if (stillExists) groupId = existing.id;
    }
    plans.push({ name: group.name, tabIds, groupId });
  }

  // First, add tabs to groups that already exist (so those groups stay alive).
  const remaining = [];
  for (const plan of plans) {
    if (plan.groupId != null) {
      try {
        await chrome.tabs.group({ tabIds: plan.tabIds, groupId: plan.groupId });
        continue;
      } catch {}
    }
    remaining.push(plan);
  }

  // Tabs that are moving between groups or into new groups: remove them from
  // their old group only after their destination is known.
  for (const plan of remaining) {
    for (const tabId of plan.tabIds) {
      const tab = validTabs.find((t) => t.id === tabId);
      if (tab && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE && tab.groupId !== plan.groupId) {
        try {
          await chrome.tabs.ungroup(tabId);
        } catch {}
      }
    }
  }

  for (const plan of remaining) {
    const existing = findExistingGroup(existingGroups, plan.name);
    if (existing) {
      const stillExists = await chrome.tabGroups.get(existing.id).catch(() => null);
      if (stillExists) {
        try {
          await chrome.tabs.group({ tabIds: plan.tabIds, groupId: existing.id });
          continue;
        } catch {}
      }
    }

    const color = pickUnusedColor(usedColors, colorIndex);
    usedColors.add(color);
    colorIndex++;
    const groupId = await chrome.tabs.group({ tabIds: plan.tabIds });
    await chrome.tabGroups.update(groupId, {
      title: plan.name,
      color,
      collapsed: false,
    });
  }

  // Count final groups in this window for the UI message.
  const finalGroups = await chrome.tabGroups.query({ windowId });
  return {
    groupCount: finalGroups.length,
    tabCount: validTabs.length,
  };
}

function pickUnusedColor(usedColors, fallbackIndex) {
  const unused = GROUP_COLORS.find((c) => !usedColors.has(c));
  if (unused) return unused;
  return GROUP_COLORS[fallbackIndex % GROUP_COLORS.length];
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

// Serialize grouping work so a manual groupTabs() and the auto-group debounce
// never run at the same time and create duplicate groups.
let groupQueue = Promise.resolve();
function runExclusive(fn) {
  const run = groupQueue.then(fn, fn);
  groupQueue = run.catch(() => {});
  return run;
}

async function autoGroupTab(tabId) {
  const config = await getConfig();
  if (!config.apiKey) return;

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return;
  }

  if (
    !tab.url ||
    tab.url.startsWith("chrome://") ||
    tab.url.startsWith("chrome-extension://") ||
    tab.url.startsWith("edge://")
  ) {
    return;
  }

  if (tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) return;

  const domain = getDomain(tab.url);
  if (!domain) return;

  // Try to find an existing group with the same domain in the SAME window.
  const windowId = tab.windowId;
  const allTabs = await chrome.tabs.query({ windowId });
  for (const other of allTabs) {
    if (other.id === tabId) continue;
    if (other.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) continue;
    if (getDomain(other.url) === domain) {
      try {
        await chrome.tabs.group({ tabIds: [tabId], groupId: other.groupId });
      } catch {}
      return;
    }
  }

  // Also match by group title (site name) when the domain itself doesn't match
  // but the model previously created a group with a matching name.
  const existingGroups = await chrome.tabGroups.query({ windowId });
  const titleMatch = existingGroups.find(
    (g) => normalizeGroupName(g.title) === normalizeGroupName(domain)
  );
  if (titleMatch) {
    try {
      await chrome.tabs.group({ tabIds: [tabId], groupId: titleMatch.id });
      return;
    } catch {}
  }

  // No existing group matches — batch with other pending tabs then ask LLM
  pendingTabs.add(tabId);
  if (autoGroupTimer) clearTimeout(autoGroupTimer);
  autoGroupTimer = setTimeout(() => classifyPendingTabs(), 3000);
}

function classifyPendingTabs() {
  return runExclusive(() => classifyPendingTabsNow());
}

async function classifyPendingTabsNow() {
  const config = await getConfig();
  if (!config.apiKey) return;

  const tabIds = [...pendingTabs];
  pendingTabs.clear();
  autoGroupTimer = null;

  const tabs = [];
  for (const id of tabIds) {
    try {
      const t = await chrome.tabs.get(id);
      if (
        t.url &&
        !t.url.startsWith("chrome://") &&
        !t.url.startsWith("chrome-extension://") &&
        !t.url.startsWith("edge://") &&
        t.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE
      ) {
        tabs.push(t);
      }
    } catch {}
  }
  if (tabs.length === 0) return;

  // Group pending tabs by window so each prompt only sees the groups from its
  // own window. Mixing windows was one cause of duplicate group names.
  const byWindow = new Map();
  for (const tab of tabs) {
    if (!byWindow.has(tab.windowId)) byWindow.set(tab.windowId, []);
    byWindow.get(tab.windowId).push(tab);
  }

  for (const [windowId, windowTabs] of byWindow) {
    await classifyPendingTabsInWindow(windowId, windowTabs, config);
  }
}

async function classifyPendingTabsInWindow(windowId, tabs, config) {
  const existingGroups = await chrome.tabGroups.query({ windowId });
  const groupCtx = existingGroups
    .map((g) => `[${g.id}] "${g.title}"`)
    .join(", ");

  const tabList = tabs
    .map((t, i) => `${i + 1}. title: "${t.title}" | url: ${t.url}`)
    .join("\n");

  const prompt = `You are a browser tab organizer. Place each new tab into the best group.

Existing groups in this window: ${groupCtx || "none"}

New tabs (1-indexed):
${tabList}

Output format (JSON only, no explanation):
{"assignments": [{"tabs": [1, 2], "existingGroupId": 123}], "newGroups": [{"name": "<group name>", "tabs": [3]}]}

Rules:
- Same domain as an existing group → assign to that group (use existingGroupId).
- existingGroupId must be one of the ids listed above; do not invent ids.
- Strongly related topic to an existing group → assign to that group.
- If a new group fits an existing group by name, assign to that group instead of creating a duplicate.
- No fitting existing group → create a new one with a specific site/topic name.
- Group names: match the language of the page title. Never use generic labels like "工具", "开发".
- Every tab must appear in exactly one entry.`;

  try {
    let content;
    try {
      content = await callLLM(prompt, config);
    } catch {
      return;
    }
    const result = JSON.parse(content);

    // Re-read groups in case another grouping pass changed them while the LLM
    // request was in flight.
    const freshGroups = await chrome.tabGroups.query({ windowId });
    const freshById = new Map(freshGroups.map((g) => [g.id, g]));
    const usedColors = new Set(freshGroups.map((g) => g.color));
    let colorIndex = 0;

    if (result.assignments) {
      for (const a of result.assignments) {
        const ids = (a.tabs || [])
          .map((idx) => tabs[idx - 1]?.id)
          .filter(Boolean);
        if (ids.length === 0) continue;

        // Resolve the target group: prefer the id if it still exists, otherwise
        // fall back to an existing group with the same name. Never create a new
        // group here — that is how duplicates happened.
        let groupId = null;
        if (a.existingGroupId && freshById.has(a.existingGroupId)) {
          groupId = a.existingGroupId;
        } else if (a.name) {
          const match = findExistingGroup(freshGroups, a.name);
          if (match) groupId = match.id;
        }

        if (groupId) {
          try {
            await chrome.tabs.group({ tabIds: ids, groupId });
          } catch {}
        }
      }
    }

    if (result.newGroups) {
      for (const g of result.newGroups) {
        const ids = (g.tabs || [])
          .map((idx) => tabs[idx - 1]?.id)
          .filter(Boolean);
        if (ids.length === 0) continue;

        // Reuse an existing group with the same name instead of creating a
        // duplicate.
        const existing = findExistingGroup(freshGroups, g.name);
        if (existing) {
          const stillExists = await chrome.tabGroups.get(existing.id).catch(() => null);
          if (stillExists) {
            try {
              await chrome.tabs.group({ tabIds: ids, groupId: existing.id });
              continue;
            } catch {}
          }
        }

        const color = pickUnusedColor(usedColors, colorIndex);
        usedColors.add(color);
        colorIndex++;
        const groupId = await chrome.tabs.group({ tabIds: ids });
        await chrome.tabGroups.update(groupId, {
          title: g.name,
          color,
          collapsed: false,
        });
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
        chrome.tabs.query({ windowId: tab.windowId }).then((allTabs) => {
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
    resolveWindowId(message, sender)
      .then((windowId) => groupTabs(windowId))
      .then((result) => sendResponse({ success: true, ...result }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === "ungroupAll") {
    resolveWindowId(message, sender).then(async (windowId) => {
      if (windowId == null) {
        sendResponse({ success: false, error: "NO_WINDOW" });
        return;
      }
      const tabs = await chrome.tabs.query({ windowId });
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
