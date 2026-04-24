const state = {
  summaries: [],
  currentRecord: null,
  currentId: "",
  searchTerms: [],
  delimiterCallId: "",
  downloadDirectory: "",
};

const dom = {
  captureStatus: document.getElementById("captureStatus"),
  transcriptList: document.getElementById("transcriptList"),
  emptyState: document.getElementById("emptyState"),
  detailView: document.getElementById("detailView"),
  videoTitle: document.getElementById("videoTitle"),
  videoUrl: document.getElementById("videoUrl"),
  segmentCount: document.getElementById("segmentCount"),
  candidateCount: document.getElementById("candidateCount"),
  callCount: document.getElementById("callCount"),
  downloadDirectory: document.getElementById("downloadDirectory"),
  downloadStatus: document.getElementById("downloadStatus"),
  extensionId: document.getElementById("extensionId"),
  downloadCurrentButton: document.getElementById("downloadCurrentButton"),
  candidateList: document.getElementById("candidateList"),
  callList: document.getElementById("callList"),
  searchTerms: document.getElementById("searchTerms"),
  exportStatus: document.getElementById("exportStatus"),
  selectThroughButton: document.getElementById("selectThroughButton"),
  deleteButton: document.getElementById("deleteButton"),
};

function chromeLocalGet(defaults) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(defaults, (result) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
      } else {
        resolve(result);
      }
    });
  });
}

function chromeRuntimeMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
      } else {
        resolve(response);
      }
    });
  });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function flexiblePhraseRegex(phrase) {
  const words = TranscriptAnalysis.normalizeForMatch(phrase).split(" ").filter(Boolean);
  if (!words.length) {
    return null;
  }
  return new RegExp(`\\b${words.map(escapeRegExp).join("[\\s\\W_]+")}\\b`, "gi");
}

function kindForMatchType(matchType) {
  if (matchType === "canonical") {
    return "canonical";
  }
  if (String(matchType || "").includes("fuzzy")) {
    return "fuzzy";
  }
  return "fallback";
}

function addPhraseRule(rules, phrase, kind, priority, current = false) {
  const regex = flexiblePhraseRegex(phrase);
  if (regex) {
    rules.push({ regex, kind, priority, current });
  }
}

function highlightRulesForCandidate(candidate) {
  const rules = [];
  if (candidate?.matches?.length) {
    for (const match of candidate.matches) {
      addPhraseRule(rules, match.matchedText, kindForMatchType(match.matchType), 100, true);
    }
  } else if (candidate?.matchedText) {
    addPhraseRule(rules, candidate.matchedText, kindForMatchType(candidate.matchType), 100, true);
  }

  [
    /\b(?:if[\s\W_]+the[\s\W_]+|the[\s\W_]+)?(?:election|electen|elections?)(?:[\s\W_]+\w+){0,3}[\s\W_]+held(?:[\s\W_]+\w+){0,3}[\s\W_]+today(?:[\s\W_]+\w+){0,5}[\s\W_]+harris(?:[\s\W_]+\w+){0,5}[\s\W_]+trump\b/gi,
    /\bwho[\s\W_]+would[\s\W_]+you[\s\W_]+rather(?:[\s\W_]+\w+){0,6}[\s\W_]+vote[\s\W_]+for\b/gi,
    /\bwhy(?:[\s\W_]+\w+){0,5}[\s\W_]+do[\s\W_]+you[\s\W_]+support[\s\W_]+trump\b/gi,
    /\bwhy(?:[\s\W_]+\w+){0,5}[\s\W_]+you[\s\W_]+support[\s\W_]+trump\b/gi,
    /\bwhy(?:[\s\W_]+\w+){0,5}[\s\W_]+vote[\s\W_]+for\b/gi,
    /\bwhy(?:[\s\W_]+\w+){0,5}[\s\W_]+for[\s\W_]+trump\b/gi,
  ].forEach((regex) => rules.push({ regex, kind: "fallback", priority: 90 }));

  addPhraseRule(rules, "how old are you", "canonical", 80);
  addPhraseRule(rules, "do you support trump", "canonical", 80);
  addPhraseRule(rules, "how old", "fuzzy", 60);
  addPhraseRule(rules, "old are you", "fuzzy", 60);
  addPhraseRule(rules, "next person", "fuzzy", 60);
  addPhraseRule(rules, "next individual", "fuzzy", 60);
  addPhraseRule(rules, "you support trump", "fallback", 50);
  addPhraseRule(rules, "vote for", "fallback", 50);
  addPhraseRule(rules, "voted for", "fallback", 50);
  addPhraseRule(rules, "for trump", "fallback", 45);

  const numberWords = [
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
    "twenty",
    "thirty",
    "forty",
    "fifty",
    "sixty",
    "seventy",
    "eighty",
    "ninety",
    "hundred",
  ].join("|");
  rules.push({
    regex: new RegExp(`\\b(?:\\d{1,3}|${numberWords})(?:[\\s\\W_]+(?:\\d{1,3}|${numberWords})){0,3}[\\s\\W_]+years?[\\s\\W_]+old\\b`, "gi"),
    kind: "fallback",
    priority: 50,
  });
  rules.push({
    regex: new RegExp(`\\bi[\\s\\W_]*(?:m|am)[\\s\\W_]+(?:\\d{1,3}|${numberWords})(?:[\\s\\W_]+(?:\\d{1,3}|${numberWords})){0,3}\\b`, "gi"),
    kind: "fuzzy",
    priority: 60,
  });

  return rules;
}

function collectHighlightRanges(text, candidate) {
  const ranges = [];
  for (const rule of highlightRulesForCandidate(candidate)) {
    rule.regex.lastIndex = 0;
    let match = rule.regex.exec(text);
    while (match) {
      if (match[0]) {
        ranges.push({
          start: match.index,
          end: match.index + match[0].length,
          kind: rule.kind,
          priority: rule.priority,
          current: rule.current,
        });
      }
      match = rule.regex.exec(text);
    }
  }

  const accepted = [];
  for (const range of ranges.sort((left, right) => {
    if (right.priority !== left.priority) {
      return right.priority - left.priority;
    }
    return (right.end - right.start) - (left.end - left.start);
  })) {
    const overlaps = accepted.some((existing) => range.start < existing.end && range.end > existing.start);
    if (!overlaps) {
      accepted.push(range);
    }
  }
  return accepted.sort((left, right) => left.start - right.start);
}

function renderHighlightedRangeSlice(source, sliceStart, sliceEnd, ranges) {
  let cursor = sliceStart;
  let html = "";

  for (const range of ranges) {
    if (range.end <= sliceStart || range.start >= sliceEnd) {
      continue;
    }

    const start = Math.max(range.start, sliceStart);
    const end = Math.min(range.end, sliceEnd);
    if (end <= start) {
      continue;
    }

    html += escapeHtml(source.slice(cursor, start));
    const classes = ["match-highlight", `match-${range.kind}`];
    if (range.current) {
      classes.push("match-current");
    }
    html += `<mark class="${classes.join(" ")}">${escapeHtml(source.slice(start, end))}</mark>`;
    cursor = end;
  }

  html += escapeHtml(source.slice(cursor, sliceEnd));
  return html;
}

function renderHighlightedText(text, candidate) {
  const value = String(text || "");
  if (!value) {
    return "";
  }

  const ranges = collectHighlightRanges(value, candidate);
  if (!ranges.length) {
    return escapeHtml(value);
  }

  return renderHighlightedRangeSlice(value, 0, value.length, ranges);
}

function candidateFocusSegments(candidate) {
  const segments = state.currentRecord?.segments || [];
  const start = Number(candidate.segmentIndex);
  const end = Number(candidate.segmentEndIndex ?? candidate.segmentIndex);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return [];
  }

  return segments.filter((segment, index) => {
    const segmentIndex = Number(segment.index ?? index);
    return segmentIndex >= start && segmentIndex <= end;
  });
}

function segmentByIndex(segmentIndex) {
  const segments = state.currentRecord?.segments || [];
  return segments.find((segment, index) => Number(segment.index ?? index) === Number(segmentIndex));
}

function renderSegmentLine(segment, candidate, extraClass = "") {
  if (!segment) {
    return "";
  }
  const timestamp = segment.timestamp || TranscriptAnalysis.formatTimestamp(segment.start);
  const timestampHtml = timestamp ? `<span class="line-timestamp">${escapeHtml(timestamp)}</span> ` : "";
  const classes = ["focus", extraClass].filter(Boolean).join(" ");
  return `<span class="${classes}">${timestampHtml}${renderHighlightedText(segment.text || segment.raw || "", candidate)}</span>`;
}

function renderLongGenericNextRun(candidate) {
  const run = candidate.genericNextRun;
  if (!run) {
    return "";
  }

  const firstStart = Number(run.firstSegmentIndex);
  const firstEnd = Number(run.firstSegmentEndIndex ?? run.firstSegmentIndex);
  const lastStart = Number(run.lastSegmentIndex);
  const lastEnd = Number(run.lastSegmentEndIndex ?? run.lastSegmentIndex);
  const blockStart = Number(candidate.segmentIndex);
  const blockEnd = Number(candidate.segmentEndIndex ?? candidate.segmentIndex);
  const firstWindowStart = Math.min(blockStart, firstStart - 1);
  const firstWindowEnd = firstEnd + 1;
  const lastWindowStart = lastStart - 1;
  const lastWindowEnd = Math.max(blockEnd, lastEnd + 1);
  const firstWindow = [];
  const lastWindow = [];

  for (let index = firstWindowStart; index <= firstWindowEnd; index += 1) {
    const segment = segmentByIndex(index);
    if (segment) {
      firstWindow.push({ index, segment });
    }
  }

  for (let index = lastWindowStart; index <= lastWindowEnd; index += 1) {
    const segment = segmentByIndex(index);
    if (segment) {
      lastWindow.push({ index, segment });
    }
  }

  const firstIndexes = new Set(firstWindow.map((item) => item.index));
  const visibleLastWindow = lastWindow.filter((item) => !firstIndexes.has(item.index));
  const omittedStart = Math.max(...firstWindow.map((item) => item.index)) + 1;
  const omittedEnd = Math.min(...visibleLastWindow.map((item) => item.index)) - 1;
  const omittedCount = Number.isFinite(omittedStart) && Number.isFinite(omittedEnd)
    ? Math.max(0, omittedEnd - omittedStart + 1)
    : run.omittedLineCount || 0;

  return [
    ...firstWindow.map(({ segment }) => renderSegmentLine(segment, candidate, "context-focus")),
    `<span class="ellipsis-line">... ${omittedCount} transcript line${omittedCount === 1 ? "" : "s"} omitted ...</span>`,
    ...visibleLastWindow.map(({ segment }) => renderSegmentLine(segment, candidate, "context-focus")),
  ].join("");
}

function renderHighlightedFocusSegments(candidate) {
  if (candidate.longGenericNextRun) {
    return renderLongGenericNextRun(candidate);
  }

  const segments = candidateFocusSegments(candidate);
  if (!segments.length) {
    const focusLines = candidate.context?.focusLines?.length
      ? candidate.context.focusLines
      : [candidate.context?.line || ""].filter(Boolean);
    return focusLines
      .map((line) => `<span class="focus">${renderHighlightedText(line, candidate)}</span>`)
      .join("");
  }

  const texts = segments.map((segment) => String(segment.text || ""));
  const combinedText = texts.join("\n");
  const ranges = collectHighlightRanges(combinedText, candidate);
  let offset = 0;

  return segments
    .map((segment, index) => {
      const text = texts[index];
      const start = offset;
      const end = start + text.length;
      offset = end + 1;

      const timestamp = segment.timestamp || TranscriptAnalysis.formatTimestamp(segment.start);
      const timestampHtml = timestamp ? `<span class="line-timestamp">${escapeHtml(timestamp)}</span> ` : "";
      return `<span class="focus">${timestampHtml}${renderHighlightedRangeSlice(combinedText, start, end, ranges)}</span>`;
    })
    .join("");
}

function formatDate(value) {
  if (!value) {
    return "";
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

function formatDuration(seconds) {
  const safeSeconds = Math.max(0, Number(seconds) || 0);
  const whole = Math.floor(safeSeconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  const frames = Math.round((safeSeconds - whole) * 10);
  const suffix = frames ? `.${frames}` : "";
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}${suffix}`;
  }
  return `${minutes}:${String(secs).padStart(2, "0")}${suffix}`;
}

function termsFromTextarea() {
  return dom.searchTerms.value
    .split(/\r?\n/)
    .map((term) => term.trim())
    .filter(Boolean);
}

function candidateCounts(record) {
  const candidates = record?.callStartCandidates || [];
  return {
    total: candidates.length,
    accepted: candidates.filter((candidate) => candidate.status === "accepted").length,
    pending: candidates.filter((candidate) => candidate.status === "pending").length,
    rejected: candidates.filter((candidate) => candidate.status === "rejected").length,
  };
}

function candidateOverlaps(left, right) {
  const leftStart = Number(left.segmentIndex);
  const leftEnd = Number(left.segmentEndIndex ?? left.segmentIndex);
  const rightStart = Number(right.segmentIndex);
  const rightEnd = Number(right.segmentEndIndex ?? right.segmentIndex);
  if (![leftStart, leftEnd, rightStart, rightEnd].every(Number.isFinite)) {
    return false;
  }
  return leftStart <= rightEnd && rightStart <= leftEnd;
}

function preserveCandidateStatuses(nextCandidates, previousCandidates) {
  const previousById = new Map((previousCandidates || []).map((candidate) => [candidate.id, candidate.status]));
  return nextCandidates.map((candidate) => {
    if (previousById.has(candidate.id)) {
      return { ...candidate, status: previousById.get(candidate.id) };
    }

    const overlapping = (previousCandidates || []).filter((previous) => candidateOverlaps(candidate, previous));
    if (overlapping.some((previous) => previous.status === "accepted")) {
      return { ...candidate, status: "accepted" };
    }
    if (overlapping.length && overlapping.every((previous) => previous.status === "rejected")) {
      return { ...candidate, status: "rejected" };
    }
    return candidate;
  });
}

function rankedCalls() {
  return [...(state.currentRecord?.calls || [])].sort((left, right) => {
    if (right.duration !== left.duration) {
      return right.duration - left.duration;
    }
    return left.start - right.start;
  });
}

function callKey(call) {
  return String(call?.candidateId || call?.id || "");
}

async function saveCurrentRecord() {
  if (!state.currentRecord) {
    return null;
  }
  state.currentRecord.calls = TranscriptAnalysis.buildCalls(state.currentRecord);
  state.currentRecord.searchTerms = state.searchTerms;
  state.currentRecord = await TranscriptStore.saveTranscript(state.currentRecord);
  await refreshSummaries();
  return state.currentRecord;
}

async function refreshSummaries() {
  state.summaries = await TranscriptStore.listTranscripts();
  renderTranscriptList();
}

function renderTranscriptList() {
  if (!state.summaries.length) {
    dom.transcriptList.innerHTML = `<div class="transcript-item"><span class="transcript-meta">No stored transcripts</span></div>`;
    return;
  }

  dom.transcriptList.innerHTML = state.summaries
    .map((summary) => {
      const active = summary.id === state.currentId ? " active" : "";
      const title = summary.video?.title || summary.id;
      return `
        <button class="transcript-item${active}" type="button" data-id="${escapeHtml(summary.id)}">
          <span class="transcript-title">${escapeHtml(title)}</span>
          <span class="transcript-meta">${summary.segmentCount} segments · ${summary.acceptedCount}/${summary.candidateCount} accepted · ${summary.selectedCount} selected</span>
          <span class="transcript-meta">${escapeHtml(formatDate(summary.updatedAt || summary.capturedAt))}</span>
        </button>
      `;
    })
    .join("");
}

function renderStatus(lastCaptureStatus) {
  if (!lastCaptureStatus?.message) {
    dom.captureStatus.textContent = "";
    return;
  }
  dom.captureStatus.textContent = lastCaptureStatus.message;
}

function renderDownloadStatus(lastDownloadStatus) {
  if (!lastDownloadStatus?.message) {
    dom.downloadStatus.textContent = "Native host not checked yet. Install it with native-host/install_native_host.bat using this extension ID.";
    return;
  }

  const pieces = [lastDownloadStatus.message];
  if (lastDownloadStatus.phase) {
    pieces.push(`phase: ${lastDownloadStatus.phase}`);
  }
  if (lastDownloadStatus.downloadDir) {
    pieces.push(`folder: ${lastDownloadStatus.downloadDir}`);
  }
  if (lastDownloadStatus.videoPath) {
    pieces.push(`video: ${lastDownloadStatus.videoPath}`);
  }
  if (lastDownloadStatus.audioPath) {
    pieces.push(`audio: ${lastDownloadStatus.audioPath}`);
  }
  dom.downloadStatus.textContent = pieces.join(" | ");
}

function renderCurrentRecord() {
  const record = state.currentRecord;
  dom.emptyState.hidden = Boolean(record);
  dom.detailView.hidden = !record;
  dom.deleteButton.disabled = !record;
  dom.downloadCurrentButton.disabled = !record;

  if (!record) {
    return;
  }

  const counts = candidateCounts(record);
  dom.videoTitle.textContent = record.video?.title || record.id;
  dom.videoUrl.href = record.video?.url || "#";
  dom.videoUrl.textContent = record.video?.url || "";
  dom.segmentCount.textContent = String(record.segments?.length || 0);
  dom.candidateCount.textContent = `${counts.accepted}/${counts.total}`;
  dom.callCount.textContent = String(record.calls?.length || 0);

  dom.searchTerms.value = state.searchTerms.join("\n");
  renderCandidates();
  renderCalls();
}

function renderCandidates() {
  const candidates = state.currentRecord?.callStartCandidates || [];
  if (!candidates.length) {
    dom.candidateList.innerHTML = `<div class="candidate-row"><span class="candidate-meta">No candidates found.</span></div>`;
    return;
  }

  dom.candidateList.innerHTML = candidates
    .map((candidate) => {
      const flags = (candidate.flags || []).map((flag) => `<span>${escapeHtml(flag)}</span>`).join(" · ");
      const focusHtml = renderHighlightedFocusSegments(candidate);
      const beforeHtml = candidate.longGenericNextRun
        ? ""
        : `<span>${renderHighlightedText(candidate.context?.before || "", candidate)}</span>`;
      const afterHtml = candidate.longGenericNextRun
        ? ""
        : `<span>${renderHighlightedText(candidate.context?.after || "", candidate)}</span>`;
      return `
        <article class="candidate-row" data-id="${escapeHtml(candidate.id)}">
          <div class="candidate-main">
            <div>
              <div class="candidate-meta">
                ${escapeHtml(candidate.timestamp)} ·
                <span class="confidence-${escapeHtml(candidate.confidence)}">${escapeHtml(candidate.confidence)}</span> ·
                ${escapeHtml(candidate.matchType)}
              </div>
              ${
                candidate.boundaryReason === "last_canonical_in_block"
                  ? `<div class="candidate-meta">call boundary: ${escapeHtml(candidate.boundaryTimestamp || "")} · ${escapeHtml(candidate.boundaryMatchedText || "canonical")}</div>`
                  : ""
              }
              ${flags ? `<div class="candidate-meta">${flags}</div>` : ""}
            </div>
            <div class="candidate-actions">
              <span class="status-pill status-${escapeHtml(candidate.status)}">${escapeHtml(candidate.status)}</span>
              <button type="button" data-action="candidate-status" data-status="accepted">Accept</button>
              <button type="button" data-action="candidate-status" data-status="pending">Pending</button>
              <button type="button" data-action="candidate-status" data-status="rejected">Reject</button>
            </div>
          </div>
          <div class="candidate-line">
            ${beforeHtml}
            ${focusHtml}
            ${afterHtml}
          </div>
        </article>
      `;
    })
    .join("");
}

function renderCalls() {
  const calls = rankedCalls();
  dom.selectThroughButton.disabled = !state.delimiterCallId;
  if (!calls.length) {
    dom.callList.innerHTML = `<div class="call-row"><span></span><span class="call-meta">No accepted call starts yet.</span></div>`;
    return;
  }

  const terms = termsFromTextarea();
  dom.callList.innerHTML = calls
    .map((call, index) => {
      const checked = call.selected ? " checked" : "";
      const key = callKey(call);
      const delimiterChecked = state.delimiterCallId === key ? " checked" : "";
      const hits = TranscriptAnalysis.findSearchHits(state.currentRecord, call, terms);
      return `
        <article class="call-row" data-id="${escapeHtml(key)}">
          <input class="call-select" type="checkbox" aria-label="Select call" data-action="call-selected"${checked}>
          <div>
            <div class="call-main">
              <div>
                <div class="call-title">#${index + 1} · ${escapeHtml(call.label)} · ${formatDuration(call.duration)}</div>
                <div class="call-meta">
                  ${TranscriptAnalysis.formatTimestamp(call.start)} to ${TranscriptAnalysis.formatTimestamp(call.end)}
                  · candidate ${escapeHtml(call.sourceCandidate?.confidence || "")}/${escapeHtml(call.sourceCandidate?.matchType || "")}
                  · ${hits.length} search hits
                </div>
              </div>
            </div>
            <div class="time-inputs">
              <label>Start <input type="number" step="0.1" min="0" data-action="call-time" data-field="start" value="${Number(call.start).toFixed(1)}"></label>
              <label>End <input type="number" step="0.1" min="0" data-action="call-time" data-field="end" value="${Number(call.end).toFixed(1)}"></label>
            </div>
          </div>
          <div class="call-actions">
            <label class="mini-meta">
              <input type="radio" name="delimiter" data-action="delimiter" value="${escapeHtml(key)}"${delimiterChecked}>
              delimiter
            </label>
          </div>
        </article>
      `;
    })
    .join("");
}

async function selectTranscript(id) {
  if (!id) {
    state.currentRecord = null;
    state.currentId = "";
    renderTranscriptList();
    renderCurrentRecord();
    return;
  }

  const record = await TranscriptStore.getTranscript(id);
  if (!record) {
    state.currentRecord = null;
    state.currentId = "";
    renderCurrentRecord();
    return;
  }

  state.currentRecord = record;
  state.currentId = record.id;
  state.delimiterCallId = "";
  state.searchTerms = record.searchTerms?.length ? record.searchTerms : await TranscriptStore.getSearchTerms();

  if (!record.callStartCandidates?.length || record.detectionVersion !== TranscriptAnalysis.DETECTION_VERSION) {
    record.callStartCandidates = preserveCandidateStatuses(
      TranscriptAnalysis.detectCallStartCandidates(record),
      record.callStartCandidates || [],
    );
    record.detectionVersion = TranscriptAnalysis.DETECTION_VERSION;
  }
  record.calls = TranscriptAnalysis.buildCalls(record);
  await TranscriptStore.saveTranscript(record);

  renderTranscriptList();
  renderCurrentRecord();
}

async function setCandidateStatus(candidateId, status) {
  const candidate = (state.currentRecord?.callStartCandidates || []).find((item) => item.id === candidateId);
  if (!candidate) {
    return;
  }
  candidate.status = status;
  state.currentRecord.calls = TranscriptAnalysis.buildCalls(state.currentRecord);
  await saveCurrentRecord();
  renderCurrentRecord();
}

async function setCallSelected(key, selected) {
  const call = (state.currentRecord?.calls || []).find((item) => callKey(item) === key);
  if (!call) {
    return;
  }
  call.selected = selected;
  state.currentRecord = await TranscriptStore.saveTranscript(state.currentRecord);
  await refreshSummaries();
}

async function setCallTime(key, field, value) {
  const call = (state.currentRecord?.calls || []).find((item) => callKey(item) === key);
  const number = Number(value);
  if (!call || !Number.isFinite(number)) {
    return;
  }
  call[field] = Math.max(0, number);
  if (field === "start") {
    call.manualStart = true;
  }
  if (field === "end") {
    call.manualEnd = true;
  }
  if (call.end < call.start) {
    call.end = call.start;
    call.manualEnd = true;
  }
  call.duration = Math.max(0, call.end - call.start);
  state.currentRecord = await TranscriptStore.saveTranscript(state.currentRecord);
  await refreshSummaries();
  renderCurrentRecord();
}

async function saveTerms() {
  state.searchTerms = await TranscriptStore.saveSearchTerms(termsFromTextarea());
  if (state.currentRecord) {
    state.currentRecord.searchTerms = state.searchTerms;
    state.currentRecord = await TranscriptStore.saveTranscript(state.currentRecord);
  }
  dom.searchTerms.value = state.searchTerms.join("\n");
  dom.exportStatus.textContent = `Saved ${state.searchTerms.length} search terms.`;
  renderCalls();
}

async function acceptHighConfidence() {
  for (const candidate of state.currentRecord?.callStartCandidates || []) {
    if (candidate.confidence === "high") {
      candidate.status = "accepted";
    }
  }
  state.currentRecord.calls = TranscriptAnalysis.buildCalls(state.currentRecord);
  await saveCurrentRecord();
  renderCurrentRecord();
}

async function rebuildCandidatesAndCalls() {
  if (!state.currentRecord) {
    return;
  }
  const previousStatuses = new Map(
    (state.currentRecord.callStartCandidates || []).map((candidate) => [candidate.id, candidate.status]),
  );
  const previousCandidates = state.currentRecord.callStartCandidates || [];
  state.currentRecord.callStartCandidates = preserveCandidateStatuses(
    TranscriptAnalysis.detectCallStartCandidates(state.currentRecord),
    previousCandidates,
  ).map((candidate) => ({
    ...candidate,
    status: previousStatuses.get(candidate.id) || candidate.status,
  }));
  state.currentRecord.detectionVersion = TranscriptAnalysis.DETECTION_VERSION;
  state.currentRecord.calls = TranscriptAnalysis.buildCalls(state.currentRecord);
  await saveCurrentRecord();
  renderCurrentRecord();
}

async function selectThroughDelimiter() {
  const calls = rankedCalls();
  const cutoff = calls.findIndex((call) => callKey(call) === state.delimiterCallId);
  if (cutoff === -1) {
    return;
  }
  const selectedIds = new Set(calls.slice(0, cutoff + 1).map((call) => callKey(call)));
  for (const call of state.currentRecord.calls) {
    call.selected = selectedIds.has(callKey(call));
  }
  state.currentRecord = await TranscriptStore.saveTranscript(state.currentRecord);
  await refreshSummaries();
  renderCurrentRecord();
}

async function clearSelection() {
  for (const call of state.currentRecord?.calls || []) {
    call.selected = false;
  }
  state.currentRecord = await TranscriptStore.saveTranscript(state.currentRecord);
  await refreshSummaries();
  renderCurrentRecord();
}

async function saveDownloadDirectory() {
  state.downloadDirectory = dom.downloadDirectory.value.trim();
  await TranscriptStore.setSetting("downloadDirectory", state.downloadDirectory);
  dom.downloadStatus.textContent = state.downloadDirectory
    ? `Saved download folder: ${state.downloadDirectory}`
    : "Saved empty folder setting; native host will use its default Downloads folder.";
}

async function chooseDownloadDirectory() {
  dom.downloadStatus.textContent = "Opening native folder picker...";
  const response = await chromeRuntimeMessage({
    type: "LP_CHOOSE_DOWNLOAD_DIR",
    initialDir: dom.downloadDirectory.value.trim(),
  });
  if (!response?.ok) {
    dom.downloadStatus.textContent = response?.error || "Native folder picker failed.";
    return;
  }
  if (response.status === "cancelled") {
    dom.downloadStatus.textContent = "Folder picker cancelled.";
    return;
  }
  dom.downloadDirectory.value = response.directory || "";
  await saveDownloadDirectory();
}

async function testNativeHost() {
  dom.downloadStatus.textContent = "Checking native host...";
  const response = await chromeRuntimeMessage({ type: "LP_PING_NATIVE_HOST" });
  if (response?.ok) {
    dom.downloadStatus.textContent = response.message || "Native host is installed.";
    if (!dom.downloadDirectory.value.trim() && response.defaultDir) {
      dom.downloadDirectory.value = response.defaultDir;
    }
  } else {
    dom.downloadStatus.textContent = response?.error || "Native host is not installed.";
  }
}

async function downloadCurrentVideo() {
  if (!state.currentRecord) {
    return;
  }
  await saveDownloadDirectory();
  const response = await chromeRuntimeMessage({
    type: "LP_START_MEDIA_DOWNLOAD",
    videoId: state.currentRecord.video?.id || state.currentRecord.id,
    url: state.currentRecord.video?.url || "",
    title: state.currentRecord.video?.title || "",
  });
  dom.downloadStatus.textContent = response?.ok
    ? "Started 1080p H.264 video + AAC audio download."
    : response?.error || "Download failed to start.";
}

function downloadJson(payload, filename) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function exportSelectedJson() {
  if (!state.currentRecord) {
    return;
  }

  await saveTerms();
  const record = state.currentRecord;
  const ranked = rankedCalls();
  const selected = ranked.filter((call) => call.selected);
  if (!selected.length) {
    dom.exportStatus.textContent = "No selected calls to export.";
    return;
  }

  const selectedCalls = selected.map((call) => {
    const durationRank = ranked.findIndex((rankedCall) => rankedCall.id === call.id) + 1;
    const segments = TranscriptAnalysis.segmentsForCall(record, call);
    const searchHits = TranscriptAnalysis.findSearchHits(record, call, state.searchTerms);
    return {
      ...call,
      durationRank,
      startTimestamp: TranscriptAnalysis.formatTimestamp(call.start),
      endTimestamp: TranscriptAnalysis.formatTimestamp(call.end),
      transcriptExcerpt: TranscriptAnalysis.transcriptExcerpt(record, call),
      segments,
      searchHits,
    };
  });

  const payload = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    video: record.video,
    transcript: record.transcript,
    segments: record.segments,
    callStartCandidates: record.callStartCandidates,
    selectedCalls,
    searchTerms: state.searchTerms,
  };

  const safeId = String(record.video?.id || record.id || "youtube").replace(/[^a-z0-9_-]+/gi, "_");
  downloadJson(payload, `${safeId}_selected_calls.json`);
  dom.exportStatus.textContent = `Exported ${selectedCalls.length} selected calls.`;
}

async function deleteCurrent() {
  if (!state.currentRecord) {
    return;
  }
  const id = state.currentRecord.id;
  await TranscriptStore.deleteTranscript(id);
  state.currentRecord = null;
  state.currentId = "";
  await refreshSummaries();
  renderCurrentRecord();
}

function hashVideoId() {
  const match = location.hash.match(/video=([^&]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function loadApp() {
  dom.extensionId.value = chrome.runtime.id;
  state.downloadDirectory = await TranscriptStore.getSetting("downloadDirectory", "");
  dom.downloadDirectory.value = state.downloadDirectory;

  const { lastCaptureStatus, lastDownloadStatus } = await chromeLocalGet({
    lastCaptureStatus: null,
    lastDownloadStatus: null,
  });
  renderStatus(lastCaptureStatus);
  renderDownloadStatus(lastDownloadStatus);
  state.searchTerms = await TranscriptStore.getSearchTerms();
  await refreshSummaries();

  const initialId = hashVideoId() || lastCaptureStatus?.videoId || state.summaries[0]?.id || "";
  await selectTranscript(initialId);
}

dom.transcriptList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-id]");
  if (button) {
    await selectTranscript(button.dataset.id);
  }
});

dom.candidateList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-action='candidate-status']");
  if (!button) {
    return;
  }
  const row = button.closest("[data-id]");
  await setCandidateStatus(row.dataset.id, button.dataset.status);
});

dom.callList.addEventListener("change", async (event) => {
  const row = event.target.closest("[data-id]");
  if (!row) {
    return;
  }
  const action = event.target.dataset.action;
  if (action === "call-selected") {
    await setCallSelected(row.dataset.id, event.target.checked);
  } else if (action === "delimiter") {
    state.delimiterCallId = event.target.value;
    renderCalls();
  }
});

dom.callList.addEventListener("blur", async (event) => {
  if (event.target.dataset.action !== "call-time") {
    return;
  }
  const row = event.target.closest("[data-id]");
  await setCallTime(row.dataset.id, event.target.dataset.field, event.target.value);
}, true);

document.getElementById("refreshButton").addEventListener("click", loadApp);
document.getElementById("deleteButton").addEventListener("click", deleteCurrent);
document.getElementById("acceptHighButton").addEventListener("click", acceptHighConfidence);
document.getElementById("rebuildButton").addEventListener("click", rebuildCandidatesAndCalls);
document.getElementById("saveTermsButton").addEventListener("click", saveTerms);
document.getElementById("exportButton").addEventListener("click", exportSelectedJson);
document.getElementById("selectThroughButton").addEventListener("click", selectThroughDelimiter);
document.getElementById("clearSelectionButton").addEventListener("click", clearSelection);
document.getElementById("chooseDownloadDirButton").addEventListener("click", chooseDownloadDirectory);
document.getElementById("saveDownloadDirButton").addEventListener("click", saveDownloadDirectory);
document.getElementById("testNativeHostButton").addEventListener("click", testNativeHost);
document.getElementById("downloadCurrentButton").addEventListener("click", downloadCurrentVideo);
dom.searchTerms.addEventListener("input", renderCalls);

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.lastDownloadStatus) {
    renderDownloadStatus(changes.lastDownloadStatus.newValue);
  }
  if (areaName === "local" && changes.lastCaptureStatus) {
    renderStatus(changes.lastCaptureStatus.newValue);
  }
});

loadApp().catch((error) => {
  console.error(error);
  dom.captureStatus.textContent = error?.message || String(error);
});
