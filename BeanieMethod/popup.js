// =====================
// CONFIG
// =====================
let PLACE_ID = 109983668079237; // Will be extracted from URL
const LIMIT = 100;
const RATE_LIMIT_MS = 5000;
const CACHE_TTL_MS = 10 * 60;

let searchSaveTimer = null;

// =====================
// URL VALIDATION
// =====================
function extractPlaceIdFromUrl(url) {
  const match = url.match(/roblox\.com\/games\/(\d+)(?:\/[^#!?]+)?#!\/game-instances/);
  const PLACE_ID = match ? match[1] : null;
  return PLACE_ID;
}


async function validateAndExtractPlaceId() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const currentTab = tabs[0];
  
  if (!currentTab || !currentTab.url) {
    return null;
  }
  
  return extractPlaceIdFromUrl(currentTab.url);
}

// =====================
// STORAGE SAFE WRAPPER
// =====================
const storage = {
  async get(key) {
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      return new Promise(resolve => chrome.storage.local.get(key, d => resolve(d[key] ?? null)));
    }
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  },
  async set(key, value) {
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
      return new Promise(resolve => chrome.storage.local.set({ [key]: value }, resolve));
    }
    localStorage.setItem(key, JSON.stringify(value));
  }
};

const settingsStore = {
  async load() {
    return new Promise(resolve => {
      if (chrome?.storage?.local) {
        chrome.storage.local.get("settings", d => resolve(d.settings || {}));
      } else {
        resolve(JSON.parse(localStorage.getItem("settings") || "{}"));
      }
    });
  },
  save(data) {
    if (chrome?.storage?.local) {
      chrome.storage.local.set({ settings: data });
    } else {
      localStorage.setItem("settings", JSON.stringify(data));
    }
  }
};

// =====================
// JOINED SERVERS TRACKING
// =====================
const joinedServersStore = {
  async load(placeId) {
    const key = `joinedServers_${placeId}`;
    const data = await storage.get(key);
    return data || [];
  },
  
  async add(placeId, accessCode) {
    const key = `joinedServers_${placeId}`;
    const joined = await this.load(placeId);
    if (!joined.includes(accessCode)) {
      joined.push(accessCode);
      await storage.set(key, joined);
    }
  },
  
  async toggle(placeId, accessCode) {
    const key = `joinedServers_${placeId}`;
    let joined = await this.load(placeId);
    const index = joined.indexOf(accessCode);
    
    if (index > -1) {
      joined.splice(index, 1);
    } else {
      joined.push(accessCode);
    }
    
    await storage.set(key, joined);
  },
  
  async clear(placeId) {
    const key = `joinedServers_${placeId}`;
    await storage.set(key, []);
  },
  
  async isJoined(placeId, accessCode) {
    const joined = await this.load(placeId);
    return joined.includes(accessCode);
  }
};

// =====================
// SOUNDS (Howler)
// =====================
const doneSound = new Howl({ src: ["sounds/done.mp3"], volume: 0.22 });

function playDone() {
  try { doneSound.play(); } catch {}
}

// =====================
// Toastify
// =====================
function notify(text, type = "info") {
  const colors = {
    info: "#1f2430",
    success: "#1e3a2b",
    warn: "#3a2f1e",
    error: "#3a1e1e"
  };

  if (typeof Toastify === "undefined") {
    return;
  }

  Toastify({
    text,
    duration: 2500,
    gravity: "bottom",
    position: "right",
    style: {
      background: colors[type] || colors.info,
      border: "1px solid #2a3244",
      borderRadius: "8px",
      fontSize: "12px",
      color: "#e6e6e6"
    }
  }).showToast();
}

// =====================
// STATE
// =====================
let currentCursor = "";
let nextCursor = null;
let endReached = false;
let loading = false;

let totalServers = 0;
let serversWithPlayers = 0;
let serversWithPlayersNoOwner = 0;
let maxPages = 1;
let currentPage = 1;

let pendingAction = { reset: true, useCurrent: false, next: false };
let abortTotals = false;

// =====================
// ANIMATED COUNTER
// =====================
let currentDisplayCount = 0;
let targetCount = 0;
let counterInterval = null;

function animateCountTo(newTarget) {
  targetCount = newTarget;
  
  if (counterInterval) clearInterval(counterInterval);
  
  const speeds = [20, 30, 50, 70, 100];
  const speed = speeds[Math.floor(Math.random() * speeds.length)];
  
  const diff = targetCount - currentDisplayCount;
  const totalTime = 5000;
  const updateInterval = 50;
  const totalUpdates = totalTime / updateInterval;
  const increment = Math.max(1, Math.floor(diff / totalUpdates));
  
  counterInterval = setInterval(() => {
    if (abortTotals) {
      clearInterval(counterInterval);
      return;
    }
    
    if (currentDisplayCount < targetCount) {
      currentDisplayCount = Math.min(currentDisplayCount + increment, targetCount);
      liveCount.textContent = `${currentDisplayCount} found`;
    } else {
      clearInterval(counterInterval);
    }
  }, updateInterval);
}

// =====================
// ELEMENTS
// =====================
const serversDiv = document.getElementById("servers");
const statusEl = document.getElementById("status");
const pageInfoEl = document.getElementById("pageInfo");
const totalServersEl = document.getElementById("totalServers");
const serversWithPlayersEl = document.getElementById("serversWithPlayers");
const serversWithPlayersNoOwnerEl = document.getElementById("serversWithPlayersNoOwner");
const showOwnerInsideCb = document.getElementById("showOwnerInside");
const onlyOnePlayerCb = document.getElementById("onlyOnePlayer");
const hideJoinedCb = document.getElementById("hideJoined");

const searchInput = document.getElementById("search");

const loadingOverlay = document.getElementById("loadingOverlay");
const loadingText = document.getElementById("loadingText");
const liveCount = document.getElementById("liveCount");

const skipTotalsCb = document.getElementById("skipTotals");
const skipScanBtn = document.getElementById("skipScan");
const scanTotalsAgainBtn = document.getElementById("scanTotalsAgain");
const clearJoinedBtn = document.getElementById("clearJoined");

const progressBar = document.getElementById("progressBar");
const errorContainer = document.getElementById("errorContainer");

// =====================
// UI HELPERS
// =====================

showOwnerInsideCb.addEventListener("change", () => {
  settingsStore.save({
    skipTotals: skipTotalsCb.checked,
    showOwnerInside: showOwnerInsideCb.checked,
    onlyOnePlayer: onlyOnePlayerCb?.checked,
    hideJoined: hideJoinedCb?.checked,
    search: searchInput.value
  });

  loadServers({ useCurrent: true });
});

onlyOnePlayerCb.addEventListener("change", () => {
  settingsStore.save({
    skipTotals: skipTotalsCb.checked,
    showOwnerInside: showOwnerInsideCb.checked,
    onlyOnePlayer: onlyOnePlayerCb.checked,
    hideJoined: hideJoinedCb?.checked,
    search: searchInput.value
  });

  loadServers({ useCurrent: true });
});

hideJoinedCb.addEventListener("change", () => {
  settingsStore.save({
    skipTotals: skipTotalsCb.checked,
    showOwnerInside: showOwnerInsideCb.checked,
    onlyOnePlayer: onlyOnePlayerCb?.checked,
    hideJoined: hideJoinedCb.checked,
    search: searchInput.value
  });

  loadServers({ useCurrent: true });
});

skipTotalsCb.addEventListener("change", () => {
  settingsStore.save({
    skipTotals: skipTotalsCb.checked,
    showOwnerInside: showOwnerInsideCb.checked,
    onlyOnePlayer: onlyOnePlayerCb?.checked,
    hideJoined: hideJoinedCb?.checked,
    search: searchInput.value
  });
});

searchInput.addEventListener("input", () => {
  clearTimeout(searchSaveTimer);
  searchSaveTimer = setTimeout(() => {
    settingsStore.save({
      skipTotals: skipTotalsCb.checked,
      showOwnerInside: showOwnerInsideCb.checked,
      onlyOnePlayer: onlyOnePlayerCb?.checked,
      hideJoined: hideJoinedCb?.checked,
      search: searchInput.value
    });
  }, 300);
});

clearJoinedBtn.addEventListener("click", async () => {
  if (!PLACE_ID) return;
  
  await joinedServersStore.clear(PLACE_ID);
  notify("Cleared joined servers list", "success");
  loadServers({ useCurrent: true });
});

function setButtonsDisabled(v) {
  document.querySelectorAll("button").forEach(b => {
    if (b.id === "skipScan") return;
    b.disabled = v;
  });
}

function showLoading(show) {
  loadingOverlay.classList.toggle("hidden", !show);
  if (!show) {
    progressBar.style.width = "0%";
    currentDisplayCount = 0;
    if (counterInterval) clearInterval(counterInterval);
  }
}

function setStatus(t) {
  statusEl.textContent = t;
}

function updateTopStats() {
  totalServersEl.textContent = totalServers ? String(totalServers) : "?";
  serversWithPlayersEl.textContent = serversWithPlayers ? String(serversWithPlayers) : "?";
  serversWithPlayersNoOwnerEl.textContent = serversWithPlayersNoOwner ? String(serversWithPlayersNoOwner) : "?";
}

function updatePageInfo() {
  const mp = maxPages ? maxPages : "?";
  pageInfoEl.textContent = `Page ${currentPage} / ${mp}`;
}

function showSkeletons() {
  serversDiv.innerHTML = "";
  for (let i = 0; i < 3; i++) {
    const sk = document.createElement("div");
    sk.className = "skeleton";
    serversDiv.appendChild(sk);
  }
}

function showError(message) {
  errorContainer.innerHTML = `
    <div class="error-box animate__animated animate__fadeIn">
      <div class="error-icon">⚠️</div>
      <div class="error-title">Wrong Page</div>
      <div class="error-message">${message}</div>
      <div class="error-help">Navigate to: <code>roblox.com/games/GAMEID#!/game-instances</code></div>
    </div>
  `;
  errorContainer.classList.remove("hidden");
  document.querySelector(".panel").classList.add("hidden");
}

// =====================
// ROBLOX TAB
// =====================
async function getRobloxTab() {
  const tabs = await chrome.tabs.query({});
  return tabs.find(t => t.url && t.url.includes("roblox.com"));
}

// =====================
// SERVER PLAYER CHECK
// =====================

function serverHasPlayers(s) {
  const ownerId = s.owner?.id;

  if (Array.isArray(s.playerTokens) && s.playerTokens.length > 0) return true;

  if (Array.isArray(s.players) && s.players.some(p => p.id !== ownerId)) return true;

  return false;
}

function ownerIsInside(s) {
  const ownerId = s.owner?.id;
  return Array.isArray(s.players) && ownerId && s.players.some(p => p.id === ownerId);
}

function countPlayersExcludingOwner(s) {
  const ownerId = s.owner?.id;

  if (Array.isArray(s.playerTokens) && s.playerTokens.length > 0) {
    return s.playerTokens.length;
  }

  if (Array.isArray(s.players)) {
    return s.players.filter(p => p.id !== ownerId).length;
  }

  return 0;
}

// =====================
// CACHE (Totals)
// =====================
async function loadTotalsCache() {
  const cached = await storage.get("totalsCache");
  if (!cached) return false;
  if (Date.now() - cached.ts > CACHE_TTL_MS) return false;

  totalServers = cached.totalServers;
  serversWithPlayers = cached.serversWithPlayers;
  serversWithPlayersNoOwner = cached.serversWithPlayersNoOwner || 0;
  maxPages = cached.maxPages;

  updateTopStats();
  updatePageInfo();
  return true;
}

async function saveTotalsCache() {
  await storage.set("totalsCache", {
    ts: Date.now(),
    totalServers,
    serversWithPlayers,
    serversWithPlayersNoOwner,
    maxPages
  });
}

// =====================
// TOTAL SCAN
// =====================
async function fetchTotals(options = {}) {
  const force = !!options.force;
  if (!force && skipTotalsCb?.checked) {
    await loadTotalsCache();
    return;
  }

  abortTotals = false;
  showLoading(true);
  setButtonsDisabled(true);

  loadingText.textContent = "Loading private servers...";
  liveCount.textContent = "0 found";
  progressBar.style.width = "0%";

  let cursor = "";
  let found = 0;
  let pages = 0;
  let estimatedTotal = 0;

  totalServers = 0;
  serversWithPlayers = 0;
  serversWithPlayersNoOwner = 0;
  maxPages = 1;
  currentDisplayCount = 0;
  targetCount = 0;

  while (!abortTotals) {
    const url =
      `https://games.roblox.com/v1/games/${PLACE_ID}/private-servers` +
      `?limit=${LIMIT}&sortOrder=Desc&excludeFullGames=false&cursor=${cursor}`;

    const res = await fetch(url, { credentials: "include" });

    if (res.status === 429) {
      loadingText.textContent = "Rate limited, waiting...";
      await new Promise(r => setTimeout(r, RATE_LIMIT_MS));
      continue;
    }

    const json = await res.json();
    const data = json.data || [];

    pages++;
    found += data.length;
    totalServers += data.length;

    for (const s of data) {
      if (!serverHasPlayers(s)) continue;

      serversWithPlayers++;

      if (!ownerIsInside(s)) {
        serversWithPlayersNoOwner++;
      }
    }

    totalServersEl.textContent = String(totalServers);
    serversWithPlayersEl.textContent = String(serversWithPlayers);
    serversWithPlayersNoOwnerEl.textContent = String(serversWithPlayersNoOwner);

    animateCountTo(found);

    if (json.nextPageCursor) {
      estimatedTotal = found + 100;
    } else {
      estimatedTotal = found;
    }
    
    const progressPercent = (found / Math.max(estimatedTotal, 1)) * 100;
    progressBar.style.width = `${Math.min(progressPercent, 100)}%`;

    if (!json.nextPageCursor) {
      cursor = "";
      break;
    }
    cursor = json.nextPageCursor;
  }

  if (!abortTotals) {
    currentDisplayCount = found;
    liveCount.textContent = `${found} found`;
    progressBar.style.width = "100%";
    
    maxPages = Math.max(1, pages);
    currentPage = 1;
    await saveTotalsCache();
    playDone();
    notify("Totals scan complete", "success");
  } else {
    notify("Totals scan skipped", "warn");
  }

  showLoading(false);
  setButtonsDisabled(false);
  updatePageInfo();
  setStatus("Ready");
}

// =====================
// RATE LIMIT RESUME
// =====================
function retrySameActionAfterRateLimit() {
  setStatus("Rate limited, retrying...");
  setButtonsDisabled(true);
  setTimeout(() => {
    loadServers(pendingAction);
  }, RATE_LIMIT_MS);
}

// =====================
// LOAD SERVERS
// =====================
async function loadServers(action = {}) {
  if (loading) return;
  loading = true;

  pendingAction = {
    reset: !!action.reset,
    useCurrent: !!action.useCurrent,
    next: !!action.next
  };

  setButtonsDisabled(true);

  if (pendingAction.reset) {
    currentCursor = "";
    nextCursor = null;
    endReached = false;
    currentPage = 1;
  }

  const cursorToUse =
    pendingAction.useCurrent ? currentCursor :
    pendingAction.next ? nextCursor :
    currentCursor;

  if (pendingAction.next && !nextCursor) {
    loading = false;
    setButtonsDisabled(false);
    notify("Last page reached", "warn");
    return;
  }

  showSkeletons();
  setStatus("Loading servers…");

  const url =
    `https://games.roblox.com/v1/games/${PLACE_ID}/private-servers` +
    `?limit=${LIMIT}&sortOrder=Desc&excludeFullGames=false&cursor=${cursorToUse || ""}`;

  let res;
  try {
    res = await fetch(url, { credentials: "include" });
  } catch {
    loading = false;
    setButtonsDisabled(false);
    setStatus("Network error.");
    return;
  }

  if (res.status === 429) {
    loading = false;
    retrySameActionAfterRateLimit();
    return;
  }

  const json = await res.json();

  currentCursor = cursorToUse || "";
  nextCursor = json.nextPageCursor;
  endReached = !nextCursor;

  if (pendingAction.next) currentPage++;
  if (endReached && maxPages) currentPage = Math.min(currentPage, maxPages);

  serversDiv.innerHTML = "";
  const search = (searchInput?.value || "").toLowerCase().trim();

  let shown = 0;

  for (const s of json.data || []) {
    const ownerId = s.owner?.id;

    const hasOwnerInside = ownerIsInside(s);
    if (hasOwnerInside && !showOwnerInsideCb.checked) continue;

    if (!serverHasPlayers(s)) continue;

    if (search && Array.isArray(s.players) && s.players.length > 0) {
      const ok = s.players.some(p =>
        p.id !== ownerId &&
        ((p.name || "").toLowerCase().includes(search) ||
         (p.displayName || "").toLowerCase().includes(search))
      );
      if (!ok) continue;
    }

    const count = countPlayersExcludingOwner(s);

    if (onlyOnePlayerCb?.checked && count !== 1) continue;

    // Check if already joined
    const isJoined = await joinedServersStore.isJoined(PLACE_ID, s.accessCode);
    
    // Skip if hideJoined is enabled and server is joined
    if (hideJoinedCb?.checked && isJoined) continue;

    const card = document.createElement("div");
    card.className = "server animate__animated animate__fadeInUp";
    card.style.setProperty("--animate-duration", "0.22s");

    const warn = hasOwnerInside
      ? `<span class="danger" title="Dangerous! Has Owner Inside">⚠ </span>`
      : "";
    
    const joinedBadge = isJoined
      ? `<span class="joined-badge" title="Already joined this server">✓ Joined</span>`
      : "";

    card.innerHTML = `
      <div class="server-title">
        <span class="srvname">${s.name || "Unnamed Server"}</span>
        ${warn}
        ${joinedBadge}
      </div>
      <div class="server-meta">Owner: ${s.owner?.name || "Unknown"} • Players: ${count}</div>
      <div class="server-actions">
        <button class="join ${isJoined ? 'joined' : ''}">Join</button>
        <button class="toggle-joined">${isJoined ? 'Unmark' : 'Mark Joined'}</button>
      </div>
    `;

    const dangerEl = card.querySelector(".danger");
    if (dangerEl) {
      dangerEl.addEventListener("click", (e) => {
        e.stopPropagation();
        notify("Dangerous! Has Owner Inside", "warn");
      });
    }

    card.querySelector(".join").onclick = async () => {
      const robloxTab = await getRobloxTab();
      if (!robloxTab) {
        notify("Open Roblox first", "error");
        return;
      }

      chrome.scripting.executeScript({
        target: { tabId: robloxTab.id },
        world: "MAIN",
        func: (placeId, code) => {
          if (window.Roblox?.GameLauncher?.joinPrivateGame) {
            Roblox.GameLauncher.joinPrivateGame(placeId, code, null);
          }
        },
        args: [PLACE_ID, s.accessCode]
      });

      // Mark as joined
      await joinedServersStore.add(PLACE_ID, s.accessCode);
      notify("Joining…", "success");
      
      // Refresh to show joined badge
      setTimeout(() => loadServers({ useCurrent: true }), 500);
    };

    card.querySelector(".toggle-joined").onclick = async () => {
      await joinedServersStore.toggle(PLACE_ID, s.accessCode);
      const nowJoined = await joinedServersStore.isJoined(PLACE_ID, s.accessCode);
      notify(nowJoined ? "Marked as joined" : "Unmarked", "info");
      loadServers({ useCurrent: true });
    };

    serversDiv.appendChild(card);
    shown++;
  }

  updateTopStats();
  updatePageInfo();

  setStatus(
    shown === 0
      ? "No servers found."
      : endReached
        ? `Loaded ${shown} servers. (Last page)`
        : `Loaded ${shown} servers.`
  );

  loading = false;
  setButtonsDisabled(false);
}

// =====================
// EVENTS
// =====================
document.getElementById("firstPage").onclick = () => {
  loadServers({ reset: true });
};

document.getElementById("refreshCurrent").onclick = () => {
  loadServers({ useCurrent: true });
};

document.getElementById("next").onclick = () => {
  loadServers({ next: true });
};

if (scanTotalsAgainBtn) scanTotalsAgainBtn.onclick = async () => {
  await fetchTotals({ force: true });
};

skipScanBtn.onclick = () => {
  abortTotals = true;
  if (counterInterval) clearInterval(counterInterval);
  showLoading(false);
  setButtonsDisabled(false);
  playDone();
};

// =====================
// INIT
// =====================
(async () => {
  // Validate URL first
  PLACE_ID = await validateAndExtractPlaceId();
  
  if (!PLACE_ID) {
    showError("This extension only works on Roblox game instance pages.");
    return;
  }

  // Restore saved settings
  const savedSettings = await settingsStore.load();

  if (savedSettings.skipTotals !== undefined) {
    skipTotalsCb.checked = savedSettings.skipTotals;
  }

  if (savedSettings.search !== undefined) {
    searchInput.value = savedSettings.search;
  }

  if (savedSettings.showOwnerInside !== undefined) {
    showOwnerInsideCb.checked = savedSettings.showOwnerInside;
  }

  if (savedSettings.onlyOnePlayer !== undefined && onlyOnePlayerCb) {
    onlyOnePlayerCb.checked = savedSettings.onlyOnePlayer;
  }

  if (savedSettings.hideJoined !== undefined && hideJoinedCb) {
    hideJoinedCb.checked = savedSettings.hideJoined;
  }

  await loadTotalsCache();
  updateTopStats();
  updatePageInfo();

  if (!skipTotalsCb.checked) {
    await fetchTotals();
  }
  await loadServers({ reset: true });
})();