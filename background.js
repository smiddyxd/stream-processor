importScripts("storage.js", "transcript-analysis.js");

const PAGE_MENU_ID = "capture-youtube-livestream-page-transcript";
const LINK_MENU_ID = "capture-youtube-livestream-link-transcript";
const MENU_IDS = new Set([PAGE_MENU_ID, LINK_MENU_ID]);
const HOST_NAME = "com.livestreamprocessor.host";

function chromeCall(fn, ...args) {
  return new Promise((resolve, reject) => {
    fn(...args, (result) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
      } else {
        resolve(result);
      }
    });
  });
}

function extractVideoId(rawUrl) {
  if (!rawUrl) {
    return "";
  }
  try {
    const url = new URL(rawUrl);
    if (url.hostname === "youtu.be") {
      return url.pathname.split("/").filter(Boolean)[0] || "";
    }
    if (url.searchParams.get("v")) {
      return url.searchParams.get("v") || "";
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if ((parts[0] === "shorts" || parts[0] === "live" || parts[0] === "embed") && parts[1]) {
      return parts[1];
    }
  } catch (_error) {
    return "";
  }
  return "";
}

function watchUrl(videoId) {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

function contextUrl(info, tab) {
  return info.linkUrl || info.srcUrl || info.pageUrl || tab?.url || "";
}

async function setLastStatus(status) {
  await chromeCall(chrome.storage.local.set.bind(chrome.storage.local), {
    lastCaptureStatus: {
      ...status,
      at: new Date().toISOString(),
    },
  });
}

async function setLastDownloadStatus(status) {
  await chromeCall(chrome.storage.local.set.bind(chrome.storage.local), {
    lastDownloadStatus: {
      ...status,
      at: new Date().toISOString(),
    },
  });
}

function nativeRequest(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendNativeMessage(HOST_NAME, message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      if (response?.status === "error") {
        reject(new Error(response.message || "Native host request failed."));
        return;
      }
      resolve(response);
    });
  });
}

async function annotateTranscriptDownload(videoId, response) {
  if (!videoId || !response) {
    return;
  }
  const record = await TranscriptStore.getTranscript(videoId);
  if (!record) {
    return;
  }
  record.mediaDownload = {
    downloadedAt: new Date().toISOString(),
    downloadDir: response.downloadDir || "",
    videoPath: response.videoPath || "",
    audioPath: response.audioPath || "",
    formats: response.formats || null,
  };
  await TranscriptStore.saveTranscript(record);
}

async function startMediaDownload(rawUrl, videoId, title = "") {
  const downloadDir = await TranscriptStore.getSetting("downloadDirectory", "");
  await setLastDownloadStatus({
    ok: null,
    videoId,
    message: "Starting 1080p H.264 video + AAC audio download...",
    downloadDir,
  });

  return new Promise((resolve) => {
    let settled = false;
    let port;
    try {
      port = chrome.runtime.connectNative(HOST_NAME);
    } catch (error) {
      setLastDownloadStatus({ ok: false, videoId, message: error?.message || String(error), downloadDir });
      resolve(false);
      return;
    }

    port.onMessage.addListener((response) => {
      if (response.status === "progress") {
        setLastDownloadStatus({
          ok: null,
          videoId,
          phase: response.phase || "",
          message: response.message || "Download in progress...",
          downloadDir: response.downloadDir || downloadDir,
          formats: response.formats || null,
        }).catch((error) => console.error(error));
        return;
      }

      if (response.status === "complete") {
        settled = true;
        setLastDownloadStatus({
          ok: true,
          videoId,
          phase: "complete",
          message: response.message || "Download complete.",
          downloadDir: response.downloadDir || downloadDir,
          videoPath: response.videoPath || "",
          audioPath: response.audioPath || "",
          formats: response.formats || null,
        })
          .then(() => annotateTranscriptDownload(videoId, response))
          .catch((error) => console.error(error))
          .finally(() => resolve(true));
        return;
      }

      if (response.status === "error") {
        settled = true;
        setLastDownloadStatus({
          ok: false,
          videoId,
          phase: "error",
          message: response.message || "Download failed.",
          downloadDir,
        })
          .catch((error) => console.error(error))
          .finally(() => resolve(false));
      }
    });

    port.onDisconnect.addListener(() => {
      if (!settled) {
        const message = chrome.runtime.lastError?.message || "Native download host disconnected.";
        setLastDownloadStatus({ ok: false, videoId, phase: "error", message, downloadDir })
          .catch((error) => console.error(error))
          .finally(() => resolve(false));
      }
    });

    port.postMessage({
      action: "downloadLivestream1080pSplit",
      url: rawUrl || watchUrl(videoId),
      videoId,
      title,
      downloadDir,
    });
  });
}

async function createMenus() {
  await chromeCall(chrome.contextMenus.removeAll.bind(chrome.contextMenus));
  await chromeCall(chrome.contextMenus.create.bind(chrome.contextMenus), {
    id: PAGE_MENU_ID,
    title: "Capture transcript + download 1080p media",
    contexts: ["page", "video"],
    documentUrlPatterns: ["*://*.youtube.com/*", "*://youtu.be/*"],
  });
  await chromeCall(chrome.contextMenus.create.bind(chrome.contextMenus), {
    id: LINK_MENU_ID,
    title: "Capture transcript + download 1080p media",
    contexts: ["link"],
    targetUrlPatterns: ["*://*.youtube.com/*", "*://youtu.be/*"],
  });
}

async function waitForTabComplete(tabId, timeoutMs = 60000) {
  const current = await chromeCall(chrome.tabs.get.bind(chrome.tabs), tabId);
  if (current.status === "complete") {
    return current;
  }

  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("Timed out waiting for YouTube tab to finish loading."));
    }, timeoutMs);

    function listener(updatedTabId, changeInfo, tab) {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        clearTimeout(timeoutId);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(tab);
      }
    }

    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function sendExtractionMessage(tabId) {
  try {
    return await chromeCall(chrome.tabs.sendMessage.bind(chrome.tabs), tabId, { type: "LP_EXTRACT_TRANSCRIPT" });
  } catch (_initialError) {
    await chromeCall(chrome.scripting.executeScript.bind(chrome.scripting), {
      target: { tabId },
      files: ["content-youtube.js"],
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    return chromeCall(chrome.tabs.sendMessage.bind(chrome.tabs), tabId, { type: "LP_EXTRACT_TRANSCRIPT" });
  }
}

async function openOptions(videoId) {
  const url = chrome.runtime.getURL(`options.html#video=${encodeURIComponent(videoId)}`);
  await chromeCall(chrome.tabs.create.bind(chrome.tabs), { url, active: true });
}

async function captureFromUrl(rawUrl, sourceTab) {
  const videoId = extractVideoId(rawUrl);
  if (!videoId) {
    await setLastStatus({ ok: false, message: "No YouTube video ID found for the selected item." });
    await openOptions("");
    return;
  }

  await setLastStatus({ ok: null, message: `Loading ${videoId} for transcript extraction...`, videoId });

  const sourceVideoId = extractVideoId(sourceTab?.url || "");
  const tab =
    sourceTab && sourceVideoId === videoId
      ? sourceTab
      : await chromeCall(chrome.tabs.create.bind(chrome.tabs), { url: watchUrl(videoId), active: true });

  await waitForTabComplete(tab.id);
  const response = await sendExtractionMessage(tab.id);
  if (!response?.ok) {
    throw new Error(response?.error || "Transcript extraction failed.");
  }

  const record = response.record;
  record.id = record.video?.id || videoId;
  record.callStartCandidates = TranscriptAnalysis.detectCallStartCandidates(record);
  record.detectionVersion = TranscriptAnalysis.DETECTION_VERSION;
  record.calls = TranscriptAnalysis.buildCalls(record);
  record.searchTerms = await TranscriptStore.getSearchTerms();

  const saved = await TranscriptStore.saveTranscript(record);
  await setLastStatus({
    ok: true,
    message: `Captured ${saved.segments.length} transcript segments and ${saved.callStartCandidates.length} candidate call starts.`,
    videoId: saved.id,
  });
  startMediaDownload(saved.video?.url || watchUrl(videoId), saved.id, saved.video?.title || "").catch(async (error) => {
    console.error(error);
    await setLastDownloadStatus({
      ok: false,
      videoId: saved.id,
      message: error?.message || String(error),
    });
  });
  await openOptions(saved.id);
}

chrome.runtime.onInstalled.addListener(() => {
  createMenus().catch((error) => console.error(error));
});

chrome.runtime.onStartup.addListener(() => {
  createMenus().catch((error) => console.error(error));
});

chrome.action.onClicked.addListener(() => {
  openOptions("").catch((error) => console.error(error));
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "LP_CHOOSE_DOWNLOAD_DIR") {
    nativeRequest({ action: "chooseDownloadDir", initialDir: message.initialDir || "" })
      .then((response) => sendResponse({ ok: true, ...response }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }

  if (message?.type === "LP_PING_NATIVE_HOST") {
    nativeRequest({ action: "ping" })
      .then((response) => sendResponse({ ok: true, ...response }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  }

  if (message?.type === "LP_START_MEDIA_DOWNLOAD") {
    const videoId = message.videoId || extractVideoId(message.url || "");
    startMediaDownload(message.url || watchUrl(videoId), videoId, message.title || "").catch(async (error) => {
      console.error(error);
      await setLastDownloadStatus({
        ok: false,
        videoId,
        message: error?.message || String(error),
      });
    });
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!MENU_IDS.has(info.menuItemId)) {
    return;
  }

  captureFromUrl(contextUrl(info, tab), tab).catch(async (error) => {
    console.error(error);
    await setLastStatus({ ok: false, message: error?.message || String(error) });
    await openOptions("");
  });
});
