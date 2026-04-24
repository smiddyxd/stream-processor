// Transcript matching, call construction, and search-hit export helpers.
(function attachTranscriptAnalysis(global) {
  const DETECTION_VERSION = 13;
  const SUPPORT_CANONICAL_START = "do you support trump";
  const AGE_CANONICAL_START = "how old are you";
  const CANONICAL_START = SUPPORT_CANONICAL_START;
  const FALLBACK_START = "you support trump";
  const FALLBACK_STARTS = [FALLBACK_START, "vote for", "voted for", "for trump"];
  const GENERIC_NEXT_FUZZY_STARTS = ["next person", "next individual"];
  const SUPPORT_FALLBACK_PREFIX_STARTS = ["who would you rather vote for"];
  const NUMBER_WORDS = [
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
  ];
  const AGE_CANONICAL_FUZZY_STARTS = ["how old", "old are you"];
  const WHY_FALLBACK_STARTS = [
    "why do you support trump",
    "why you support trump",
    "why would you support trump",
    "why did you support trump",
  ];
  const PREFIX_PHRASES = [
    SUPPORT_CANONICAL_START,
    AGE_CANONICAL_START,
    ...GENERIC_NEXT_FUZZY_STARTS,
    ...SUPPORT_FALLBACK_PREFIX_STARTS,
    ...FALLBACK_STARTS,
    ...WHY_FALLBACK_STARTS,
  ];

  function normalizeForMatch(text) {
    return String(text || "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function formatTimestamp(totalSeconds) {
    const secondsValue = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hours = Math.floor(secondsValue / 3600);
    const minutes = Math.floor((secondsValue % 3600) / 60);
    const seconds = secondsValue % 60;
    if (hours > 0) {
      return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    }
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  function phraseIncluded(normalizedText, normalizedPhrase) {
    return ` ${normalizedText} `.includes(` ${normalizedPhrase} `);
  }

  function lineLooksLikeCuePrefix(text) {
    const words = normalizeForMatch(text).split(" ").filter(Boolean);
    if (!words.length) {
      return false;
    }

    const normalized = normalizeForMatch(text);
    if (/\bwho would you rather\b/.test(normalized)) {
      return true;
    }

    for (const phrase of PREFIX_PHRASES) {
      const phraseWords = phrase.split(" ");
      const maxPrefix = Math.min(words.length, phraseWords.length - 1);
      for (let size = 1; size <= maxPrefix; size += 1) {
        const suffix = words.slice(-size).join(" ");
        const prefix = phraseWords.slice(0, size).join(" ");
        if (suffix === prefix) {
          return true;
        }
      }
    }

    return false;
  }

  function whyFallbackMatch(normalizedText) {
    for (const phrase of WHY_FALLBACK_STARTS) {
      if (phraseIncluded(normalizedText, phrase)) {
        return phrase;
      }
    }

    const words = normalizedText.split(" ").filter(Boolean);
    for (let index = 0; index < words.length; index += 1) {
      if (words[index] !== "why") {
        continue;
      }
      const nearby = words.slice(index, index + 6).join(" ");
      if (
        phraseIncluded(nearby, SUPPORT_CANONICAL_START) ||
        FALLBACK_STARTS.some((phrase) => phraseIncluded(nearby, phrase))
      ) {
        return nearby;
      }
    }

    return "";
  }

  function levenshtein(left, right) {
    const a = String(left || "");
    const b = String(right || "");
    const previous = Array.from({ length: b.length + 1 }, (_value, index) => index);
    const current = Array.from({ length: b.length + 1 }, () => 0);

    for (let i = 1; i <= a.length; i += 1) {
      current[0] = i;
      for (let j = 1; j <= b.length; j += 1) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      }
      for (let j = 0; j < previous.length; j += 1) {
        previous[j] = current[j];
      }
    }

    return previous[b.length];
  }

  function bestPhraseDistance(normalizedText, normalizedPhrase) {
    const words = normalizedText.split(" ").filter(Boolean);
    const phraseWords = normalizedPhrase.split(" ").filter(Boolean);
    let best = Infinity;
    let bestText = "";

    for (let size = Math.max(1, phraseWords.length - 1); size <= phraseWords.length + 1; size += 1) {
      for (let index = 0; index + size <= words.length; index += 1) {
        const candidate = words.slice(index, index + size).join(" ");
        const distance = levenshtein(candidate, normalizedPhrase);
        if (distance < best) {
          best = distance;
          bestText = candidate;
        }
      }
    }

    return { distance: best, text: bestText };
  }

  function ageCanonicalFuzzyMatch(normalized) {
    for (const phrase of AGE_CANONICAL_FUZZY_STARTS) {
      if (phraseIncluded(normalized, phrase)) {
        return phrase;
      }
    }

    const fuzzy = bestPhraseDistance(normalized, AGE_CANONICAL_START);
    if (fuzzy.distance <= 2) {
      return fuzzy.text;
    }

    return "";
  }

  function ageAnswerFallbackMatch(normalized) {
    const numberPattern = `(?:\\d{1,3}|${NUMBER_WORDS.join("|")})`;
    const pattern = new RegExp(`\\b${numberPattern}(?:\\s+${numberPattern}){0,3}\\s+years?\\s+old\\b`);
    const match = normalized.match(pattern);
    return match ? match[0] : "";
  }

  function ageAnswerFuzzyMatch(normalized) {
    const numberPattern = `(?:\\d{1,3}|${NUMBER_WORDS.join("|")})`;
    const pattern = new RegExp(`\\bi\\s*(?:m|am)\\s+${numberPattern}(?:\\s+${numberPattern}){0,3}\\b`);
    const match = normalized.match(pattern);
    return match ? match[0] : "";
  }

  function whoWouldYouRatherVoteForMatch(normalized) {
    const match = normalized.match(/\bwho\s+would\s+you\s+rather(?:\s+\w+){0,6}\s+vote\s+for\b/);
    return match ? match[0] : "";
  }

  function electionMatchupPreambleMatch(normalized) {
    const words = normalized.split(" ").filter(Boolean);

    for (let electionIndex = 0; electionIndex < words.length; electionIndex += 1) {
      if (!/^elect(?:ion|en|ions?)?$/.test(words[electionIndex])) {
        continue;
      }

      for (let heldIndex = electionIndex + 1; heldIndex <= Math.min(words.length - 1, electionIndex + 4); heldIndex += 1) {
        if (words[heldIndex] !== "held") {
          continue;
        }

        for (let todayIndex = heldIndex + 1; todayIndex <= Math.min(words.length - 1, heldIndex + 4); todayIndex += 1) {
          if (words[todayIndex] !== "today") {
            continue;
          }

          for (let harrisIndex = todayIndex + 1; harrisIndex <= Math.min(words.length - 1, todayIndex + 6); harrisIndex += 1) {
            if (words[harrisIndex] !== "harris") {
              continue;
            }

            for (let trumpIndex = harrisIndex + 1; trumpIndex <= Math.min(words.length - 1, harrisIndex + 6); trumpIndex += 1) {
              if (words[trumpIndex] !== "trump") {
                continue;
              }

              let startIndex = electionIndex;
              if (words[electionIndex - 2] === "if" && words[electionIndex - 1] === "the") {
                startIndex = electionIndex - 2;
              } else if (words[electionIndex - 1] === "the") {
                startIndex = electionIndex - 1;
              }
              return words.slice(startIndex, trumpIndex + 1).join(" ");
            }
          }
        }
      }
    }

    return "";
  }

  function classifyCandidate(windowText) {
    const normalized = normalizeForMatch(windowText);
    if (!normalized) {
      return null;
    }

    if (phraseIncluded(normalized, AGE_CANONICAL_START)) {
      return {
        cue: "age",
        confidence: "high",
        matchType: "canonical",
        matchedText: AGE_CANONICAL_START,
        status: "accepted",
      };
    }

    const ageFuzzy = ageCanonicalFuzzyMatch(normalized);
    if (ageFuzzy) {
      return {
        cue: "age",
        confidence: "medium",
        matchType: "canonical_fuzzy",
        matchedText: ageFuzzy,
        status: "pending",
      };
    }

    const ageAnswerFallback = ageAnswerFallbackMatch(normalized);
    if (ageAnswerFallback) {
      return {
        cue: "age",
        confidence: "low",
        matchType: "fallback_years_old",
        matchedText: ageAnswerFallback,
        status: "pending",
      };
    }

    const ageAnswerFuzzy = ageAnswerFuzzyMatch(normalized);
    if (ageAnswerFuzzy) {
      return {
        cue: "age",
        confidence: "medium",
        matchType: "age_answer_fuzzy",
        matchedText: ageAnswerFuzzy,
        status: "pending",
      };
    }

    for (const nextStart of GENERIC_NEXT_FUZZY_STARTS) {
      if (phraseIncluded(normalized, nextStart)) {
        return {
          cue: "generic_next",
          confidence: "medium",
          matchType: "generic_next_fuzzy",
          matchedText: nextStart,
          status: "pending",
        };
      }
    }

    const whoRatherVoteFor = whoWouldYouRatherVoteForMatch(normalized);
    if (whoRatherVoteFor) {
      return {
        cue: "support",
        confidence: "low",
        matchType: "fallback_vote_for",
        matchedText: whoRatherVoteFor,
        status: "pending",
      };
    }

    const electionMatchupPreamble = electionMatchupPreambleMatch(normalized);
    if (electionMatchupPreamble) {
      return {
        cue: "support",
        confidence: "low",
        matchType: "fallback_vote_for_preamble",
        matchedText: electionMatchupPreamble,
        status: "pending",
      };
    }

    const whyMatch = whyFallbackMatch(normalized);
    if (whyMatch) {
      return {
        cue: "support",
        confidence: "low",
        matchType: "why_fallback",
        matchedText: whyMatch,
        status: "pending",
      };
    }

    if (phraseIncluded(normalized, SUPPORT_CANONICAL_START)) {
      return {
        cue: "support",
        confidence: "high",
        matchType: "canonical",
        matchedText: SUPPORT_CANONICAL_START,
        status: "accepted",
      };
    }

    const canonicalFuzzy = bestPhraseDistance(normalized, SUPPORT_CANONICAL_START);
    if (canonicalFuzzy.distance <= 2) {
      return {
        cue: "support",
        confidence: "medium",
        matchType: "canonical_fuzzy",
        matchedText: canonicalFuzzy.text,
        status: "pending",
      };
    }

    for (const fallbackStart of FALLBACK_STARTS) {
      if (phraseIncluded(normalized, fallbackStart)) {
        return {
          cue: "support",
          confidence: "low",
          matchType:
            fallbackStart === "for trump"
              ? "fallback_for_trump"
              : fallbackStart === "vote for" || fallbackStart === "voted for"
                ? "fallback_vote_for"
                : "fallback_cutoff",
          matchedText: fallbackStart,
          status: "pending",
        };
      }
    }

    for (const fallbackStart of FALLBACK_STARTS) {
      const fallbackFuzzy = bestPhraseDistance(normalized, fallbackStart);
      if (fallbackFuzzy.distance <= 1) {
        return {
          cue: "support",
          confidence: "low",
          matchType: "fallback_fuzzy",
          matchedText: fallbackFuzzy.text,
          status: "pending",
        };
      }
    }

    return null;
  }

  function warningFlags(windowText, matchType) {
    const normalized = normalizeForMatch(windowText);
    const flags = [];
    if (matchType.includes("fallback")) {
      flags.push("fallback phrase may be a cut-off start or a non-start mention");
    }
    if (/\b(if|whether|would|why|when|asked|asking|question|said)\b/.test(normalized)) {
      flags.push("surrounding wording may indicate a quoted or non-start context");
    }
    return flags;
  }

  function candidateRank(candidate) {
    const ranks = { high: 3, medium: 2, low: 1 };
    return ranks[candidate.confidence] || 0;
  }

  function matchTypeRank(matchType) {
    if (matchType === "canonical") {
      return 4;
    }
    if (String(matchType || "").includes("fuzzy")) {
      return 3;
    }
    if (String(matchType || "").includes("fallback")) {
      return 2;
    }
    return 1;
  }

  function bestCandidate(candidates) {
    return [...candidates].sort((left, right) => {
      const confidenceDiff = candidateRank(right) - candidateRank(left);
      if (confidenceDiff !== 0) {
        return confidenceDiff;
      }
      const typeDiff = matchTypeRank(right.matchType) - matchTypeRank(left.matchType);
      if (typeDiff !== 0) {
        return typeDiff;
      }
      return left.start - right.start;
    })[0];
  }

  function classificationRank(classification) {
    return classification ? candidateRank(classification) : 0;
  }

  function shouldMergeNextCue(lineClassification, nextLineClassification) {
    return (
      lineClassification?.cue === "age" &&
      nextLineClassification?.cue === "support" &&
      !nextLineClassification.matchType.includes("why")
    );
  }

  function rawCandidateFromClassification({
    videoId,
    segments,
    index,
    focusEndIndex,
    line,
    classification,
    windowText,
  }) {
    const focusLines = segments
      .slice(index, focusEndIndex + 1)
      .map((segment) => segment?.raw || `${segment?.timestamp || formatTimestamp(segment?.start)} ${segment?.text || ""}`.trim())
      .filter(Boolean);

    return {
      id: `raw-cand-${videoId}-${line.index ?? index}-${segments[focusEndIndex]?.index ?? focusEndIndex}-${Math.round(line.start)}`,
      segmentIndex: line.index ?? index,
      segmentEndIndex: segments[focusEndIndex]?.index ?? focusEndIndex,
      start: line.start,
      timestamp: line.timestamp || formatTimestamp(line.start),
      cue: classification.cue,
      confidence: classification.confidence,
      matchType: classification.matchType,
      matchedText: classification.matchedText,
      status: classification.status,
      context: {
        before: segments[index - 1]?.raw || "",
        line: focusLines.join("\n"),
        focusLines,
        after: segments[focusEndIndex + 1]?.raw || "",
      },
      flags: warningFlags(windowText, classification.matchType),
      normalizedWindow: normalizeForMatch(windowText),
    };
  }

  function groupRawCandidates(videoId, segments, rawCandidates) {
    const isGenericNextCandidate = (candidate) => candidate.matchType === "generic_next_fuzzy";
    const longGenericNextRun = (candidates) => {
      const runs = [];
      let currentRun = [];

      for (const candidate of candidates) {
        if (isGenericNextCandidate(candidate)) {
          currentRun.push(candidate);
          continue;
        }

        if (currentRun.length > 1) {
          runs.push(currentRun);
        }
        currentRun = [];
      }

      if (currentRun.length > 1) {
        runs.push(currentRun);
      }

      return runs
        .map((run) => {
          const first = run[0];
          const last = run[run.length - 1];
          const lineGap = last.segmentIndex - first.segmentEndIndex - 1;
          return {
            firstSegmentIndex: first.segmentIndex,
            firstSegmentEndIndex: first.segmentEndIndex,
            lastSegmentIndex: last.segmentIndex,
            lastSegmentEndIndex: last.segmentEndIndex,
            omittedLineCount: Math.max(0, last.segmentIndex - first.segmentEndIndex - 3),
            occurrenceCount: run.length,
            lineGap,
          };
        })
        .filter((run) => run.lineGap > 3)
        .sort((left, right) => right.lineGap - left.lineGap)[0] || null;
    };

    const groups = [];
    for (const candidate of rawCandidates.sort((left, right) => left.segmentIndex - right.segmentIndex)) {
      const current = groups[groups.length - 1];
      const canBridgeGenericNextRun =
        current &&
        isGenericNextCandidate(candidate) &&
        current.candidates.every((existing) => isGenericNextCandidate(existing));

      if (!current || (!canBridgeGenericNextRun && candidate.segmentIndex > current.endIndex + 3)) {
        groups.push({
          startIndex: candidate.segmentIndex,
          endIndex: candidate.segmentEndIndex,
          candidates: [candidate],
        });
        continue;
      }

      current.endIndex = Math.max(current.endIndex, candidate.segmentEndIndex);
      current.candidates.push(candidate);
    }

    return groups
      .filter((group) => {
        return !group.candidates.every((candidate) => candidate.matchType === "fallback_vote_for_preamble");
      })
      .map((group) => {
      const best = bestCandidate(group.candidates);
      const startSegment = segments.find((segment, index) => Number(segment.index ?? index) === group.startIndex) || segments[group.startIndex];
      const beforeSegment = segments.find((segment, index) => Number(segment.index ?? index) === group.startIndex - 1);
      const afterSegment = segments.find((segment, index) => Number(segment.index ?? index) === group.endIndex + 1);
      const focusSegments = segments.filter((segment, index) => {
        const segmentIndex = Number(segment.index ?? index);
        return segmentIndex >= group.startIndex && segmentIndex <= group.endIndex;
      });
      const focusLines = focusSegments
        .map((segment) => segment?.raw || `${segment?.timestamp || formatTimestamp(segment?.start)} ${segment?.text || ""}`.trim())
        .filter(Boolean);
      const uniqueMatchTypes = [...new Set(group.candidates.map((candidate) => candidate.matchType))];
      const uniqueMatchedTexts = [...new Set(group.candidates.map((candidate) => candidate.matchedText).filter(Boolean))]
        .filter((text, _index, allTexts) => {
          const normalized = normalizeForMatch(text);
          return !allTexts.some((other) => {
            const otherNormalized = normalizeForMatch(other);
            return otherNormalized !== normalized && phraseIncluded(otherNormalized, normalized);
          });
        });
      const flags = [...new Set(group.candidates.flatMap((candidate) => candidate.flags || []))];
      const normalizedWindow = normalizeForMatch(focusSegments.map((segment) => segment.text || "").join(" "));
      const genericNextRun = longGenericNextRun(group.candidates);
      const boundaryCandidate = [...group.candidates]
        .filter((candidate) => candidate.matchType === "canonical")
        .sort((left, right) => {
          if (left.segmentIndex !== right.segmentIndex) {
            return right.segmentIndex - left.segmentIndex;
          }
          return right.start - left.start;
        })[0];
      const boundarySegment =
        boundaryCandidate &&
        (segments.find((segment, index) => Number(segment.index ?? index) === boundaryCandidate.segmentIndex) ||
          segments[boundaryCandidate.segmentIndex]);

      return {
        id: `cand-${videoId}-${group.startIndex}-${group.endIndex}-${Math.round(startSegment?.start || best.start || 0)}`,
        segmentIndex: group.startIndex,
        segmentEndIndex: group.endIndex,
        start: startSegment?.start ?? best.start,
        timestamp: startSegment?.timestamp || formatTimestamp(startSegment?.start ?? best.start),
        boundarySegmentIndex: boundaryCandidate?.segmentIndex ?? group.startIndex,
        boundaryStart: boundaryCandidate?.start ?? startSegment?.start ?? best.start,
        boundaryTimestamp:
          boundarySegment?.timestamp ||
          (boundaryCandidate ? formatTimestamp(boundaryCandidate.start) : startSegment?.timestamp || formatTimestamp(startSegment?.start ?? best.start)),
        boundaryMatchedText: boundaryCandidate?.matchedText || "",
        boundaryReason: boundaryCandidate ? "last_canonical_in_block" : "block_start",
        cue: best.cue,
        confidence: best.confidence,
        matchType: uniqueMatchTypes.length === 1 ? uniqueMatchTypes[0] : `match_block:${uniqueMatchTypes.join("+")}`,
        matchTypes: uniqueMatchTypes,
        matchedText: uniqueMatchedTexts.join(", "),
        matchedTexts: uniqueMatchedTexts,
        longGenericNextRun: Boolean(genericNextRun),
        genericNextRun,
        status: group.candidates.some((candidate) => candidate.status === "accepted") ? "accepted" : "pending",
        context: {
          before: beforeSegment?.raw || "",
          line: focusLines.join("\n"),
          focusLines,
          after: afterSegment?.raw || "",
        },
        matches: group.candidates.map((candidate) => ({
          cue: candidate.cue,
          confidence: candidate.confidence,
          matchType: candidate.matchType,
          matchedText: candidate.matchedText,
          segmentIndex: candidate.segmentIndex,
          segmentEndIndex: candidate.segmentEndIndex,
          start: candidate.start,
        })),
        flags,
        normalizedWindow,
      };
    });
  }

  function detectCallStartCandidates(record) {
    const videoId = record.video?.id || record.id || "video";
    const segments = record.segments || [];
    const rawCandidates = [];

    for (let index = 0; index < segments.length; index += 1) {
      const line = segments[index];
      const next = segments[index + 1];
      const lineText = line?.text || "";
      const nextText = next?.text || "";
      const combinedText = [lineText, nextText].filter(Boolean).join(" ");
      const lineClassification = classifyCandidate(lineText);
      const nextLineClassification = nextText ? classifyCandidate(nextText) : null;
      const combinedClassification = nextText ? classifyCandidate(combinedText) : null;
      const canImproveLineMatch =
        lineClassification && classificationRank(combinedClassification) > classificationRank(lineClassification);
      const canUseSplitLineMatch =
        !lineClassification && (!nextLineClassification || lineLooksLikeCuePrefix(lineText));
      let windowText = lineText;
      let classification = lineClassification;
      let focusEndIndex = index;

      if (combinedClassification && (canImproveLineMatch || canUseSplitLineMatch)) {
        windowText = combinedText;
        classification = combinedClassification;
        focusEndIndex = index + 1;
      } else if (shouldMergeNextCue(lineClassification, nextLineClassification)) {
        windowText = combinedText;
        classification = lineClassification;
        focusEndIndex = index + 1;
      }

      if (!classification || line?.start == null) {
        continue;
      }

      rawCandidates.push(
        rawCandidateFromClassification({
          videoId,
          segments,
          index,
          focusEndIndex,
          line,
          classification,
          windowText,
        }),
      );
    }

    return groupRawCandidates(videoId, segments, rawCandidates);
  }

  function lastTranscriptEnd(record) {
    const segments = record.segments || [];
    for (let index = segments.length - 1; index >= 0; index -= 1) {
      if (segments[index].end != null) {
        return segments[index].end;
      }
      if (segments[index].start != null) {
        return segments[index].start;
      }
    }
    return record.video?.duration || 0;
  }

  function buildCalls(record) {
    const existingByCandidate = new Map((record.calls || []).map((call) => [call.candidateId, call]));
    const boundaryStart = (candidate) => {
      const value = Number(candidate.boundaryStart ?? candidate.start);
      return Number.isFinite(value) ? value : 0;
    };
    const accepted = (record.callStartCandidates || [])
      .filter((candidate) => candidate.status === "accepted")
      .sort((left, right) => boundaryStart(left) - boundaryStart(right));
    const fallbackEnd = record.video?.duration || lastTranscriptEnd(record);

    return accepted.map((candidate, index) => {
      const existing = existingByCandidate.get(candidate.id) || {};
      const nextCandidate = accepted[index + 1];
      const defaultStart = boundaryStart(candidate);
      const defaultEnd = nextCandidate ? boundaryStart(nextCandidate) : fallbackEnd;
      const start = existing.manualStart && Number.isFinite(Number(existing.start)) ? Number(existing.start) : defaultStart;
      const end = Math.max(
        start,
        existing.manualEnd && Number.isFinite(Number(existing.end)) ? Number(existing.end) : defaultEnd,
      );
      const duration = Math.max(0, end - start);

      return {
        id: existing.id || `call-${String(index + 1).padStart(3, "0")}`,
        candidateId: candidate.id,
        label: existing.label || `Call ${index + 1}`,
        start,
        end,
        duration,
        selected: Boolean(existing.selected),
        manualStart: Boolean(existing.manualStart),
        manualEnd: Boolean(existing.manualEnd),
        notes: existing.notes || "",
        sourceCandidate: {
          timestamp: candidate.timestamp,
          boundaryTimestamp: candidate.boundaryTimestamp,
          boundaryStart: defaultStart,
          boundaryReason: candidate.boundaryReason,
          boundaryMatchedText: candidate.boundaryMatchedText,
          confidence: candidate.confidence,
          matchType: candidate.matchType,
          context: candidate.context,
        },
      };
    });
  }

  function segmentsForCall(record, call) {
    return (record.segments || []).filter((segment) => {
      const start = Number(segment.start);
      const end = Number(segment.end ?? segment.start);
      return Number.isFinite(start) && start < call.end && end >= call.start;
    });
  }

  function transcriptExcerpt(record, call) {
    return segmentsForCall(record, call).map((segment) => segment.raw).join("\n");
  }

  function findSearchHits(record, call, terms) {
    const cleanedTerms = (terms || []).map((term) => String(term || "").trim()).filter(Boolean);
    const segments = segmentsForCall(record, call);
    const hits = [];

    for (const segment of segments) {
      const normalizedSegment = normalizeForMatch(segment.text);
      for (const term of cleanedTerms) {
        const normalizedTerm = normalizeForMatch(term);
        if (!normalizedTerm) {
          continue;
        }

        let searchFrom = 0;
        while (searchFrom <= normalizedSegment.length) {
          const matchIndex = normalizedSegment.indexOf(normalizedTerm, searchFrom);
          if (matchIndex === -1) {
            break;
          }
          hits.push({
            term,
            timestamp: segment.timestamp || formatTimestamp(segment.start),
            originalTime: segment.start,
            callRelativeTime: Math.max(0, segment.start - call.start),
            segmentIndex: segment.index,
            text: segment.text,
            context: {
              line: segment.raw,
            },
          });
          searchFrom = matchIndex + normalizedTerm.length;
        }
      }
    }

    return hits;
  }

  global.TranscriptAnalysis = {
    DETECTION_VERSION,
    CANONICAL_START,
    FALLBACK_START,
    FALLBACK_STARTS,
    normalizeForMatch,
    formatTimestamp,
    detectCallStartCandidates,
    buildCalls,
    segmentsForCall,
    transcriptExcerpt,
    findSearchHits,
  };
})(globalThis);
