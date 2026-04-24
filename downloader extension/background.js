const HOST_NAME = "com.audiodownloader.host";

// ── Context Menu Setup ──────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(() => {
  // Parent menu
  chrome.contextMenus.create({
    id: "yt-downloader",
    title: "YouTube Download",
    contexts: ["link"],
    targetUrlPatterns: [
      "*://www.youtube.com/watch*",
      "*://youtube.com/watch*",
      "*://youtu.be/*",
      "*://www.youtube.com/playlist*",
      "*://youtube.com/playlist*",
      "*://www.youtube.com/shorts/*",
      "*://youtube.com/shorts/*",
      "*://music.youtube.com/watch*",
    ],
  });

  chrome.contextMenus.create({
    id: "download-1080p",
    parentId: "yt-downloader",
    title: "Video 1080p",
    contexts: ["link"],
  });

  chrome.contextMenus.create({
    id: "download-360p",
    parentId: "yt-downloader",
    title: "Video 360p",
    contexts: ["link"],
  });

  chrome.contextMenus.create({
    id: "download-audio",
    parentId: "yt-downloader",
    title: "Audio (MP3)",
    contexts: ["link"],
  });
});

// ── Handle Clicks ───────────────────────────────────────────────────────────

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const url = info.linkUrl;
  if (!url) return;

  let quality;
  switch (info.menuItemId) {
    case "download-1080p":
      quality = "1080p";
      break;
    case "download-360p":
      quality = "360p";
      break;
    case "download-audio":
      quality = "audio";
      break;
    default:
      return;
  }

  const isPlaylist =
    url.includes("/playlist?") || url.includes("&list=");

  notify(`Starting download: ${quality}${isPlaylist ? " (playlist)" : ""}`);

  sendToHost({ url, quality, playlist: isPlaylist });
});

// ── Native Messaging ────────────────────────────────────────────────────────

function sendToHost(message) {
  const port = chrome.runtime.connectNative(HOST_NAME);

  port.onMessage.addListener((response) => {
    if (response.status === "progress") {
      // Optional: could update a badge or notification
    } else if (response.status === "complete") {
      notify(`Download complete: ${response.filename || "done"}`);
    } else if (response.status === "error") {
      notify(`Download failed: ${response.message || "unknown error"}`);
    }
  });

  port.onDisconnect.addListener(() => {
    if (chrome.runtime.lastError) {
      notify(`Connection failed: ${chrome.runtime.lastError.message}`);
    }
  });

  port.postMessage(message);
}

// ── Notifications ───────────────────────────────────────────────────────────

function notify(message) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: "icons/icon128.png",
    title: "YouTube Downloader",
    message: message,
  });
}
