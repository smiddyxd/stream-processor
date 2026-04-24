// Shared IndexedDB storage for the extension background worker and options app.
(function attachTranscriptStore(global) {
  const DB_NAME = "livestream-transcript-processor";
  const DB_VERSION = 1;
  const TRANSCRIPTS = "transcripts";
  const SETTINGS = "settings";

  let dbPromise = null;

  function openDb() {
    if (dbPromise) {
      return dbPromise;
    }

    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(TRANSCRIPTS)) {
          const store = db.createObjectStore(TRANSCRIPTS, { keyPath: "id" });
          store.createIndex("updatedAt", "updatedAt", { unique: false });
          store.createIndex("capturedAt", "capturedAt", { unique: false });
        }
        if (!db.objectStoreNames.contains(SETTINGS)) {
          db.createObjectStore(SETTINGS, { keyPath: "key" });
        }
      };

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });

    return dbPromise;
  }

  async function transaction(storeName, mode, callback) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let callbackResult;

      tx.oncomplete = () => resolve(callbackResult);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);

      callbackResult = callback(store);
    });
  }

  function requestPromise(request) {
    return new Promise((resolve, reject) => {
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
  }

  async function saveTranscript(record) {
    const now = new Date().toISOString();
    const next = {
      ...record,
      id: record.id || record.video?.id || `video-${Date.now()}`,
      updatedAt: now,
      capturedAt: record.capturedAt || now,
    };
    await transaction(TRANSCRIPTS, "readwrite", (store) => store.put(next));
    return next;
  }

  async function getTranscript(id) {
    const db = await openDb();
    const tx = db.transaction(TRANSCRIPTS, "readonly");
    return requestPromise(tx.objectStore(TRANSCRIPTS).get(id));
  }

  async function deleteTranscript(id) {
    await transaction(TRANSCRIPTS, "readwrite", (store) => store.delete(id));
  }

  async function listTranscripts() {
    const db = await openDb();
    const tx = db.transaction(TRANSCRIPTS, "readonly");
    const records = await requestPromise(tx.objectStore(TRANSCRIPTS).getAll());
    return records
      .map((record) => ({
        id: record.id,
        video: record.video,
        capturedAt: record.capturedAt,
        updatedAt: record.updatedAt,
        segmentCount: record.segments?.length || 0,
        candidateCount: record.callStartCandidates?.length || 0,
        acceptedCount: (record.callStartCandidates || []).filter((candidate) => candidate.status === "accepted").length,
        selectedCount: (record.calls || []).filter((call) => call.selected).length,
      }))
      .sort((left, right) => String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")));
  }

  async function getSetting(key, fallbackValue) {
    const db = await openDb();
    const tx = db.transaction(SETTINGS, "readonly");
    const row = await requestPromise(tx.objectStore(SETTINGS).get(key));
    return row ? row.value : fallbackValue;
  }

  async function setSetting(key, value) {
    await transaction(SETTINGS, "readwrite", (store) => store.put({ key, value }));
    return value;
  }

  async function getSearchTerms() {
    return getSetting("searchTerms", []);
  }

  async function saveSearchTerms(terms) {
    const cleaned = [...new Set((terms || []).map((term) => String(term || "").trim()).filter(Boolean))];
    await setSetting("searchTerms", cleaned);
    return cleaned;
  }

  global.TranscriptStore = {
    saveTranscript,
    getTranscript,
    deleteTranscript,
    listTranscripts,
    getSetting,
    setSetting,
    getSearchTerms,
    saveSearchTerms,
  };
})(globalThis);
