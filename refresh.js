// Keeps the page current when the app is opened again after a while, and says when there is no connection.

const REFRESH_AFTER_MS = 5 * 60 * 1000;
let lastLoadedAt = 0;
let lastLoadedMonth = "";

function markLoaded() {
  lastLoadedAt = Date.now();
  lastLoadedMonth = localMonth();
}

// Someone with access may have added records meanwhile, and the day may have changed.
async function refreshAfterReturn() {
  const isBusy = editingRecord || editingSavingId || document.querySelector("dialog[open]")
    || monthlyCashSaveTimers.size > 0 || document.activeElement?.matches("input, select, textarea");
  if (document.hidden || !lastLoadedAt || !currentUser || localPreview || !navigator.onLine || isBusy) return;
  if (Date.now() - lastLoadedAt < REFRESH_AFTER_MS) return;
  try {
    await loadUserData({ applyStartMonth: lastLoadedMonth !== localMonth() });
  } catch (error) {
    console.error("HesapKitap refresh error:", error);
  }
}

function renderConnection() {
  document.getElementById("offlineNotice").hidden = navigator.onLine;
}

function bindRefreshEvents() {
  document.addEventListener("visibilitychange", refreshAfterReturn);
  window.addEventListener("online", () => {
    renderConnection();
    refreshAfterReturn();
  });
  window.addEventListener("offline", renderConnection);
  renderConnection();
}
