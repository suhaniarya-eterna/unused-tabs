const STORAGE_KEY = "tabActivity";
const INACTIVITY_MINUTES_KEY = "inactivityMinutes";
const LAST_CHECKED_AT_KEY = "lastCheckedAt";
const DEFAULT_INACTIVE_MINUTES = 30;
const ALLOWED_INACTIVE_MINUTES = [15, 30, 60];
const CHECK_INTERVAL_MINUTES = 1;
const NOTIFICATION_PREFIX = "tab-guardian-";

/**
 * Gets activity data from storage.
 */
async function getActivityMap() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  return result[STORAGE_KEY] || {};
}

/**
 * Saves activity data to storage.
 */
async function saveActivityMap(activityMap) {
  await chrome.storage.local.set({ [STORAGE_KEY]: activityMap });
}

/**
 * Returns the user-selected inactivity threshold.
 */
async function getInactivityMinutes() {
  const result = await chrome.storage.local.get(INACTIVITY_MINUTES_KEY);
  const storedValue = result[INACTIVITY_MINUTES_KEY];

  if (ALLOWED_INACTIVE_MINUTES.includes(storedValue)) {
    return storedValue;
  }

  return DEFAULT_INACTIVE_MINUTES;
}

/**
 * Ensures settings exist with safe defaults.
 */
async function ensureSettings() {
  const [inactivityMinutes, lastCheckedAt] = await Promise.all([
    getInactivityMinutes(),
    getLastCheckedAt()
  ]);

  await chrome.storage.local.set({
    [INACTIVITY_MINUTES_KEY]: inactivityMinutes,
    [LAST_CHECKED_AT_KEY]: lastCheckedAt
  });
}

/**
 * Gets the timestamp of the most recent inactivity check.
 */
async function getLastCheckedAt() {
  const result = await chrome.storage.local.get(LAST_CHECKED_AT_KEY);
  const value = result[LAST_CHECKED_AT_KEY];
  return typeof value === "number" ? value : 0;
}

/**
 * Saves the timestamp of the most recent inactivity check.
 */
async function setLastCheckedAt(timestamp) {
  await chrome.storage.local.set({ [LAST_CHECKED_AT_KEY]: timestamp });
}

/**
 * Upserts a tab activity record.
 */
async function updateTabActivity(tabId, updates) {
  const activityMap = await getActivityMap();
  const current = activityMap[String(tabId)] || {};

  activityMap[String(tabId)] = {
    ...current,
    ...updates
  };

  await saveActivityMap(activityMap);
}

/**
 * Removes a tab from activity storage.
 */
async function removeTabActivity(tabId) {
  const activityMap = await getActivityMap();
  delete activityMap[String(tabId)];
  await saveActivityMap(activityMap);
}

/**
 * Resets notification flags so threshold changes can trigger fresh reminders.
 */
async function resetNotificationFlags() {
  const activityMap = await getActivityMap();

  for (const tabId of Object.keys(activityMap)) {
    activityMap[tabId].notifiedInactive = false;
  }

  await saveActivityMap(activityMap);
}

/**
 * Tracks current tabs on startup so new installs have complete data.
 */
async function initializeAllTabs() {
  const tabs = await chrome.tabs.query({});
  const now = Date.now();
  const activityMap = await getActivityMap();

  for (const tab of tabs) {
    if (typeof tab.id !== "number") {
      continue;
    }

    const tabKey = String(tab.id);
    const existing = activityMap[tabKey];

    activityMap[tabKey] = {
      title: tab.title || "Untitled tab",
      url: tab.url || "",
      lastActive: existing?.lastActive || now,
      notifiedInactive: false
    };
  }

  // Keep storage in sync with currently open tabs only.
  const openTabIds = new Set(tabs.map((tab) => String(tab.id)));
  for (const tabId of Object.keys(activityMap)) {
    if (!openTabIds.has(tabId)) {
      delete activityMap[tabId];
    }
  }

  await saveActivityMap(activityMap);
}

/**
 * Updates tab activity when a tab becomes active.
 */
async function markTabAsActive(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);

    await updateTabActivity(tabId, {
      title: tab.title || "Untitled tab",
      url: tab.url || "",
      lastActive: Date.now(),
      notifiedInactive: false
    });

    await updateBadgeCount();
  } catch {
    // Tab might no longer exist.
  }
}

/**
 * Returns inactive tabs with useful metadata for popup rendering.
 */
async function getInactiveTabs(inactivityMinutes) {
  const now = Date.now();
  const thresholdMinutes = inactivityMinutes ?? await getInactivityMinutes();
  const inactivityMs = thresholdMinutes * 60 * 1000;
  const tabs = await chrome.tabs.query({});
  const tabsById = new Map(tabs.filter((t) => typeof t.id === "number").map((t) => [String(t.id), t]));
  const activityMap = await getActivityMap();

  const inactiveTabs = [];

  for (const [tabId, record] of Object.entries(activityMap)) {
    const liveTab = tabsById.get(tabId);
    if (!liveTab) {
      continue;
    }

    const lastActive = record.lastActive || 0;
    const isInactive = now - lastActive >= inactivityMs;

    if (isInactive) {
      inactiveTabs.push({
        tabId: Number(tabId),
        title: liveTab.title || record.title || "Untitled tab",
        url: liveTab.url || record.url || "",
        inactiveForMinutes: Math.floor((now - lastActive) / (60 * 1000)),
        lastActive
      });
    }
  }

  return inactiveTabs.sort((a, b) => b.inactiveForMinutes - a.inactiveForMinutes);
}

/**
 * Updates extension badge with inactive tab count.
 */
async function updateBadgeCount(inactiveTabs, inactivityMinutes) {
  const thresholdMinutes = inactivityMinutes ?? await getInactivityMinutes();
  const tabsToShow = inactiveTabs || await getInactiveTabs(thresholdMinutes);
  const count = tabsToShow.length;

  await chrome.action.setBadgeBackgroundColor({ color: "#1d7a85" });
  await chrome.action.setBadgeText({ text: count > 0 ? String(Math.min(count, 99)) : "" });
  await chrome.action.setTitle({
    title: count > 0
      ? `Tab Guardian: ${count} inactive tab(s) (${thresholdMinutes}+ min)`
      : `Tab Guardian: no inactive tabs (${thresholdMinutes}+ min)`
  });
}

/**
 * Shows notifications for newly inactive tabs.
 */
async function notifyForInactiveTabs(inactiveTabs) {
  const activityMap = await getActivityMap();

  for (const tabInfo of inactiveTabs) {
    const tabIdKey = String(tabInfo.tabId);
    const record = activityMap[tabIdKey] || {};

    if (record.notifiedInactive) {
      continue;
    }

    const notificationId = `${NOTIFICATION_PREFIX}${tabInfo.tabId}`;

    await chrome.notifications.create(notificationId, {
      type: "basic",
      iconUrl: "icon.png",
      title: "Tab Guardian Reminder",
      message: `\"${tabInfo.title}\" has been inactive for ${tabInfo.inactiveForMinutes} minutes.`,
      buttons: [
        { title: "Switch to tab" },
        { title: "Close tab" }
      ],
      priority: 1
    });

    record.notifiedInactive = true;
    activityMap[tabIdKey] = record;
  }

  await saveActivityMap(activityMap);
}

/**
 * Periodically checks tab inactivity.
 */
async function checkInactiveTabs() {
  await ensureSettings();
  await initializeAllTabs();
  const inactivityMinutes = await getInactivityMinutes();
  const inactiveTabs = await getInactiveTabs(inactivityMinutes);
  await notifyForInactiveTabs(inactiveTabs);
  await updateBadgeCount(inactiveTabs, inactivityMinutes);
  await setLastCheckedAt(Date.now());
}

chrome.runtime.onInstalled.addListener(async () => {
  await ensureSettings();
  await checkInactiveTabs();
  await chrome.alarms.create("checkInactiveTabs", { periodInMinutes: CHECK_INTERVAL_MINUTES });
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureSettings();
  await checkInactiveTabs();
  await chrome.alarms.create("checkInactiveTabs", { periodInMinutes: CHECK_INTERVAL_MINUTES });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "checkInactiveTabs") {
    await checkInactiveTabs();
  }
});

chrome.tabs.onActivated.addListener(async (activeInfo) => {
  await markTabAsActive(activeInfo.tabId);
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  // Keep tab title/url current in storage even when tab is not activated.
  if (changeInfo.title || changeInfo.url) {
    await updateTabActivity(tabId, {
      title: tab.title || "Untitled tab",
      url: tab.url || ""
    });
  }

  // If the updated tab is the active tab, treat this as fresh activity.
  if (tab.active && (changeInfo.status === "complete" || changeInfo.url)) {
    await updateTabActivity(tabId, {
      title: tab.title || "Untitled tab",
      url: tab.url || "",
      lastActive: Date.now(),
      notifiedInactive: false
    });
  }

  await updateBadgeCount();
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await removeTabActivity(tabId);
  await updateBadgeCount();
});

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    return;
  }

  const activeTabs = await chrome.tabs.query({ active: true, windowId });
  if (activeTabs[0]?.id !== undefined) {
    await markTabAsActive(activeTabs[0].id);
  }
});

chrome.notifications.onButtonClicked.addListener(async (notificationId, buttonIndex) => {
  if (!notificationId.startsWith(NOTIFICATION_PREFIX)) {
    return;
  }

  const tabId = Number(notificationId.replace(NOTIFICATION_PREFIX, ""));
  if (Number.isNaN(tabId)) {
    return;
  }

  if (buttonIndex === 0) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (typeof tab.windowId === "number") {
        await chrome.windows.update(tab.windowId, { focused: true });
      }
      await chrome.tabs.update(tabId, { active: true });
      await markTabAsActive(tabId);
    } catch {
      // Tab may no longer exist.
    }
  }

  if (buttonIndex === 1) {
    try {
      await chrome.tabs.remove(tabId);
      await removeTabActivity(tabId);
    } catch {
      // Tab may no longer exist.
    }
  }

  await chrome.notifications.clear(notificationId);
  await updateBadgeCount();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "GET_INACTIVE_TABS") {
    getInactivityMinutes()
      .then((inactivityMinutes) =>
        getInactiveTabs(inactivityMinutes).then(async (inactiveTabs) => {
          const lastCheckedAt = Date.now();
          await setLastCheckedAt(lastCheckedAt);
          return { inactivityMinutes, inactiveTabs, lastCheckedAt };
        })
      )
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));

    return true;
  }

  if (message?.type === "GET_SETTINGS") {
    Promise.all([getInactivityMinutes(), getLastCheckedAt()])
      .then(([inactivityMinutes, lastCheckedAt]) =>
        sendResponse({ ok: true, inactivityMinutes, options: ALLOWED_INACTIVE_MINUTES, lastCheckedAt })
      )
      .catch((error) => sendResponse({ ok: false, error: error.message }));

    return true;
  }

  if (message?.type === "SET_SETTINGS") {
    const inactivityMinutes = Number(message.inactivityMinutes);

    if (!ALLOWED_INACTIVE_MINUTES.includes(inactivityMinutes)) {
      sendResponse({ ok: false, error: "Unsupported inactivity option." });
      return false;
    }

    chrome.storage.local
      .set({ [INACTIVITY_MINUTES_KEY]: inactivityMinutes })
      .then(async () => {
        await resetNotificationFlags();
        await checkInactiveTabs();
        sendResponse({ ok: true, inactivityMinutes });
      })
      .catch((error) => sendResponse({ ok: false, error: error.message }));

    return true;
  }

  if (message?.type === "SWITCH_TO_TAB") {
    const tabId = message.tabId;

    chrome.tabs
      .get(tabId)
      .then(async (tab) => {
        if (typeof tab.windowId === "number") {
          await chrome.windows.update(tab.windowId, { focused: true });
        }

        await chrome.tabs.update(tabId, { active: true });
        await markTabAsActive(tabId);
        await updateBadgeCount();
        sendResponse({ ok: true });
      })
      .catch((error) => sendResponse({ ok: false, error: error.message }));

    return true;
  }

  if (message?.type === "CLOSE_TAB") {
    const tabId = message.tabId;

    chrome.tabs
      .remove(tabId)
      .then(async () => {
        await removeTabActivity(tabId);
        await updateBadgeCount();
        sendResponse({ ok: true });
      })
      .catch((error) => sendResponse({ ok: false, error: error.message }));

    return true;
  }

  return false;
});
