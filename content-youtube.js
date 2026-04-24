// YouTube transcript extractor content script.
//
// This is adapted from the imported content-youtube.js workflow in this folder:
// it keeps the transcript panel selectors/opening behavior, but returns
// timestamped structured segments for the review app instead of downloading
// text parts or pasting prompts.
(() => {
  if (globalThis.__livestreamTranscriptExtractorInstalled) {
    return;
  }
  globalThis.__livestreamTranscriptExtractorInstalled = true;

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const TRANSCRIPT_SEGMENT_SELECTOR = [
    "#segments-container ytd-transcript-segment-renderer",
    "macro-markers-panel-item-view-model transcript-segment-view-model",
  ].join(", ");

  function getTranscriptSegments() {
    return [...document.querySelectorAll(TRANSCRIPT_SEGMENT_SELECTOR)];
  }

  function normalizeText(text) {
    return String(text || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  }

  function parseTimestamp(text) {
    const match = String(text || "").trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (!match) {
      return null;
    }
    const first = Number(match[1]);
    const second = Number(match[2]);
    const third = match[3] == null ? null : Number(match[3]);
    if (third == null) {
      return first * 60 + second;
    }
    return first * 3600 + second * 60 + third;
  }

  function formatTimestamp(totalSeconds) {
    const safeSeconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hours = Math.floor(safeSeconds / 3600);
    const minutes = Math.floor((safeSeconds % 3600) / 60);
    const seconds = safeSeconds % 60;
    if (hours > 0) {
      return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    }
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  function extractTranscriptSegment(seg, index) {
    const timestamp =
      seg.querySelector(".segment-timestamp")?.innerText?.trim() ||
      seg.querySelector(".ytwTranscriptSegmentViewModelTimestamp")?.innerText?.trim() ||
      seg.querySelector('[class*="TranscriptSegmentViewModelTimestamp"]')?.innerText?.trim() ||
      "";

    const text =
      seg.querySelector(".segment-text")?.innerText?.trim() ||
      seg.querySelector('.ytwTranscriptSegmentViewModelHost span[role="text"]')?.innerText?.trim() ||
      seg.querySelector("span.yt-core-attributed-string")?.innerText?.trim() ||
      "";

    const cleanText = normalizeText(text);
    const start = parseTimestamp(timestamp);
    return {
      index,
      timestamp: timestamp || (start == null ? "" : formatTimestamp(start)),
      start,
      end: null,
      duration: null,
      text: cleanText,
      raw: normalizeText(`${timestamp} ${cleanText}`),
    };
  }

  async function openTranscriptPanel() {
    document.querySelector("#description-inner")?.click();
    await delay(1200);

    let segments = getTranscriptSegments();
    if (segments.length > 0) {
      return segments;
    }

    const transcriptButton = [...document.querySelectorAll("button, [role='button']")]
      .find((button) => {
        const label = normalizeText(
          button.innerText || button.getAttribute("aria-label") || button.getAttribute("title") || "",
        ).toLowerCase();
        return (
          label === "show transcript" ||
          label === "transcript" ||
          label === "transkript anzeigen" ||
          label.includes("show transcript") ||
          label.includes("transkript")
        );
      });

    if (!transcriptButton) {
      throw new Error("Transcript button not found on the YouTube page.");
    }

    transcriptButton.click();
    await delay(1500);

    let tries = 50;
    while (getTranscriptSegments().length === 0 && tries > 0) {
      tries -= 1;
      await delay(200);
    }

    segments = getTranscriptSegments();
    if (segments.length === 0) {
      throw new Error("Transcript panel opened, but transcript segments did not load.");
    }
    return segments;
  }

  function getVideoId() {
    const url = new URL(location.href);
    if (url.hostname === "youtu.be") {
      return url.pathname.split("/").filter(Boolean)[0] || "";
    }
    if (url.searchParams.get("v")) {
      return url.searchParams.get("v") || "";
    }
    const parts = url.pathname.split("/").filter(Boolean);
    if ((parts[0] === "shorts" || parts[0] === "live") && parts[1]) {
      return parts[1];
    }
    return "";
  }

  function getVideoTitle() {
    const title =
      document.querySelector("h1 yt-formatted-string")?.innerText ||
      document.querySelector("h1")?.innerText ||
      document.title ||
      "YouTube video";
    return normalizeText(title.replace(/\s+-\s+YouTube$/i, ""));
  }

  function getVideoDuration() {
    const video = document.querySelector("video");
    if (video && Number.isFinite(video.duration) && video.duration > 0) {
      return video.duration;
    }
    const metaDuration = document.querySelector('meta[itemprop="duration"]')?.getAttribute("content");
    if (metaDuration) {
      const match = metaDuration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/i);
      if (match) {
        return Number(match[1] || 0) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0);
      }
    }
    return null;
  }

  function fillSegmentEnds(segments, videoDuration) {
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      const next = segments.slice(index + 1).find((candidate) => candidate.start != null);
      const fallbackEnd = videoDuration != null ? videoDuration : segment.start;
      segment.end = next?.start ?? fallbackEnd ?? segment.start ?? null;
      if (segment.start != null && segment.end != null) {
        segment.duration = Math.max(0, segment.end - segment.start);
      }
    }
  }

  async function extractTranscript() {
    const segmentNodes = await openTranscriptPanel();
    const segments = segmentNodes
      .map(extractTranscriptSegment)
      .filter((segment) => segment.text && segment.start != null);

    if (segments.length === 0) {
      throw new Error("Transcript loaded, but no timestamped transcript lines could be extracted.");
    }

    const duration = getVideoDuration();
    fillSegmentEnds(segments, duration);

    const videoId = getVideoId();
    const video = {
      id: videoId,
      url: videoId ? `https://www.youtube.com/watch?v=${videoId}` : location.href,
      pageUrl: location.href,
      title: getVideoTitle(),
      duration: duration ?? segments[segments.length - 1]?.end ?? null,
    };

    return {
      id: video.id || `youtube-${Date.now()}`,
      capturedAt: new Date().toISOString(),
      video,
      transcript: segments.map((segment) => segment.raw).join("\n"),
      segments,
      callStartCandidates: [],
      calls: [],
      searchTerms: [],
    };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== "LP_EXTRACT_TRANSCRIPT") {
      return false;
    }

    extractTranscript()
      .then((record) => sendResponse({ ok: true, record }))
      .catch((error) => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  });

  globalThis.LivestreamTranscriptExtractor = { extractTranscript };
})();
