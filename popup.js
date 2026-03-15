const statusEl = document.getElementById("status");
const inactiveTabListEl = document.getElementById("inactiveTabList");
const subtitleEl = document.getElementById("subtitle");
const lastCheckedEl = document.getElementById("lastChecked");
const inactivitySelectEl = document.getElementById("inactivitySelect");
const saveSettingsBtn = document.getElementById("saveSettingsBtn");
const refreshBtn = document.getElementById("refreshBtn");
let currentInactivityMinutes = 30;

function truncate(text, maxLength = 70) {
	if (!text) {
		return "";
	}

	if (text.length <= maxLength) {
		return text;
	}

	return `${text.slice(0, maxLength - 3)}...`;
}

function setStatus(message, isError = false) {
	statusEl.textContent = message;
	statusEl.className = isError ? "error" : "empty";
	statusEl.hidden = false;
	inactiveTabListEl.hidden = true;
}

function showList() {
	statusEl.hidden = true;
	inactiveTabListEl.hidden = false;
}

function setSubtitle(minutes) {
	subtitleEl.textContent = `Inactive tab list (${minutes}+ minutes)`;
}

function setLastChecked(timestamp) {
	if (!timestamp) {
		lastCheckedEl.textContent = "Last checked: not yet";
		return;
	}

	const formatted = new Date(timestamp).toLocaleString();
	lastCheckedEl.textContent = `Last checked: ${formatted}`;
}

function sendMessage(message) {
	return new Promise((resolve, reject) => {
		chrome.runtime.sendMessage(message, (response) => {
			if (chrome.runtime.lastError) {
				reject(new Error(chrome.runtime.lastError.message));
				return;
			}

			if (!response?.ok) {
				reject(new Error(response?.error || "Unknown error"));
				return;
			}

			resolve(response);
		});
	});
}

function createTabItem(tabInfo) {
	const item = document.createElement("li");

	const titleEl = document.createElement("div");
	titleEl.className = "title";
	titleEl.textContent = truncate(tabInfo.title || "Untitled tab");

	const metaEl = document.createElement("div");
	metaEl.className = "meta";
	metaEl.textContent = `${tabInfo.inactiveForMinutes} minutes inactive`;

	const actionsEl = document.createElement("div");
	actionsEl.className = "actions";

	const switchBtn = document.createElement("button");
	switchBtn.className = "switch-btn";
	switchBtn.type = "button";
	switchBtn.textContent = "Switch";
	switchBtn.addEventListener("click", async () => {
		await sendMessage({ type: "SWITCH_TO_TAB", tabId: tabInfo.tabId });
		window.close();
	});

	const closeBtn = document.createElement("button");
	closeBtn.className = "close-btn";
	closeBtn.type = "button";
	closeBtn.textContent = "Close";
	closeBtn.addEventListener("click", async () => {
		await sendMessage({ type: "CLOSE_TAB", tabId: tabInfo.tabId });
		await loadInactiveTabs();
	});

	actionsEl.appendChild(switchBtn);
	actionsEl.appendChild(closeBtn);

	item.appendChild(titleEl);
	item.appendChild(metaEl);
	item.appendChild(actionsEl);

	return item;
}

async function loadInactiveTabs() {
	setStatus("Loading inactive tabs...");

	try {
		const response = await sendMessage({ type: "GET_INACTIVE_TABS" });
		const inactiveTabs = response.inactiveTabs || [];
		currentInactivityMinutes = response.inactivityMinutes || currentInactivityMinutes;
		setSubtitle(currentInactivityMinutes);
		setLastChecked(response.lastCheckedAt);

		inactiveTabListEl.innerHTML = "";

		if (inactiveTabs.length === 0) {
			setStatus("No inactive tabs right now. Great tab hygiene!");
			return;
		}

		for (const tabInfo of inactiveTabs) {
			inactiveTabListEl.appendChild(createTabItem(tabInfo));
		}

		showList();
	} catch (error) {
		setStatus(`Could not load tabs: ${error.message}`, true);
	}
}

async function loadSettings() {
	try {
		const response = await sendMessage({ type: "GET_SETTINGS" });
		currentInactivityMinutes = response.inactivityMinutes || currentInactivityMinutes;
		inactivitySelectEl.value = String(currentInactivityMinutes);
		setSubtitle(currentInactivityMinutes);
		setLastChecked(response.lastCheckedAt);
	} catch (error) {
		setStatus(`Could not load settings: ${error.message}`, true);
	}
}

async function saveSettings() {
	const newMinutes = Number(inactivitySelectEl.value);
	saveSettingsBtn.disabled = true;

	try {
		const response = await sendMessage({ type: "SET_SETTINGS", inactivityMinutes: newMinutes });
		currentInactivityMinutes = response.inactivityMinutes;
		setSubtitle(currentInactivityMinutes);
		await loadInactiveTabs();
	} catch (error) {
		setStatus(`Could not save settings: ${error.message}`, true);
	} finally {
		saveSettingsBtn.disabled = false;
	}
}

refreshBtn.addEventListener("click", loadInactiveTabs);
saveSettingsBtn.addEventListener("click", saveSettings);
document.addEventListener("DOMContentLoaded", async () => {
	await loadSettings();
	await loadInactiveTabs();
});
