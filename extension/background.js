// Background service worker - Coordinates between content script and offscreen document

importScripts('config.js')

let offscreenDocumentPath = 'offscreen.html'
let creatingOffscreen = false
let activeTranscribers = new Map() // tabId -> { isCapturing, mode, ... }

// Sync mode state per tab
let syncKeyIndex = 0
let syncLastFrench = {} // tabId -> string
let syncLastEnglish = {} // tabId -> string
let syncLockedLang = {} // tabId -> lang code pinned by the user via the badge

const LANG_TO_CODE = {
  english: 'en', french: 'fr', spanish: 'es', german: 'de',
  italian: 'it', portuguese: 'pt', japanese: 'ja', korean: 'ko',
  chinese: 'zh', russian: 'ru', arabic: 'ar', hindi: 'hi',
  dutch: 'nl', polish: 'pl', turkish: 'tr', swedish: 'sv',
  norwegian: 'no', danish: 'da', finnish: 'fi', czech: 'cs',
  greek: 'el', hebrew: 'he', hungarian: 'hu', thai: 'th',
  vietnamese: 'vi', indonesian: 'id', ukrainian: 'uk', romanian: 'ro',
}

// Create offscreen document (for non-sync mode)
async function setupOffscreenDocument() {
  if (creatingOffscreen) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    return setupOffscreenDocument()
  }

  creatingOffscreen = true

  try {
    if (await hasOffscreenDocument()) {
      creatingOffscreen = false
      return
    }

    await chrome.offscreen.createDocument({
      url: offscreenDocumentPath,
      reasons: ['USER_MEDIA'],
      justification: 'Capture tab audio for transcription',
    })

    console.log('[Background] Offscreen document created')
  } catch (e) {
    console.error('[Background] Failed to create offscreen document:', e)
  } finally {
    creatingOffscreen = false
  }
}

async function hasOffscreenDocument() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(offscreenDocumentPath)],
  })
  return contexts.length > 0
}

async function closeOffscreenDocument() {
  if (await hasOffscreenDocument()) {
    await chrome.offscreen.closeDocument()
    console.log('[Background] Offscreen document closed')
  }
}

// Listen for extension installation
chrome.runtime.onInstalled.addListener(() => {
  console.log('[Background] Extension installed')
})

// Handle extension icon click (toggle transcriber UI)
chrome.action.onClicked.addListener(async (tab) => {
  const tabId = tab.id

  if (activeTranscribers.has(tabId)) {
    // Hide path — tear everything down defensively, regardless of mode.
    const state = activeTranscribers.get(tabId)

    // 1) Tell the content script to stop its syncPlayer / recorder / UI.
    //    closeTranscriber is a no-op if the content script is already gone.
    try {
      await chrome.tabs.sendMessage(tabId, { action: 'closeTranscriber' })
    } catch (e) {}

    // 2) Defensively tell the offscreen to stop, even when state.mode is
    //    sync — if a prior classic capture leaked an offscreen, this will
    //    shut it down.
    chrome.runtime.sendMessage({ action: 'stopCapture', target: 'offscreen' })

    // 3) Drop per-tab state and bookkeeping.
    activeTranscribers.delete(tabId)
    delete syncLastFrench[tabId]
    delete syncLastEnglish[tabId]
    delete syncLockedLang[tabId]

    cleanupClassic()
  } else {
    // Show path — but first ensure no stale offscreen is holding the tab
    // capture stream, otherwise the user's Start click will race the
    // release and fail with "active stream".
    if (await hasOffscreenDocument()) {
      chrome.runtime.sendMessage({ action: 'stopCapture', target: 'offscreen' })
      await closeOffscreenDocument()
      await new Promise((r) => setTimeout(r, 200))
    }

    try {
      await chrome.scripting.executeScript({
        target: { tabId: tabId },
        files: ['content.js'],
      })

      activeTranscribers.set(tabId, { isCapturing: false, mode: null })
      console.log('[Background] Transcriber UI injected for tab:', tabId)
    } catch (e) {
      console.error('[Background] Failed to inject transcriber:', e)
    }
  }
})

// Handle messages
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  const senderTabId = sender.tab?.id

  // Handle messages from content script
  if (senderTabId) {
    handleContentScriptMessage(request, senderTabId, sendResponse)
    return true
  }

  // Handle messages from offscreen document (classic mode)
  if (request.action === 'transcriptionComplete' || request.action === 'translationComplete') {
    const tabId = request.tabId
    if (tabId && activeTranscribers.has(tabId)) {
      chrome.tabs
        .sendMessage(tabId, {
          action: request.action === 'transcriptionComplete' ? 'updateFrench' : 'updateEnglish',
          text: request.french || request.english,
          ...(request.langCode && { langCode: request.langCode }),
          ...(request.targetLangCode && { targetLangCode: request.targetLangCode }),
        })
        .catch(() => {
          activeTranscribers.delete(tabId)
        })
    }
    return
  }

  if (request.action === 'captureError') {
    const tabId = request.tabId
    if (tabId && activeTranscribers.has(tabId)) {
      const state = activeTranscribers.get(tabId)
      state.isCapturing = false

      chrome.tabs
        .sendMessage(tabId, {
          action: 'captureError',
          error: request.error,
        })
        .catch(() => {})
    }
    return
  }
})

async function handleContentScriptMessage(request, tabId, sendResponse) {
  switch (request.action) {
    case 'startCapture':
      await handleStartCapture(tabId, sendResponse, 'classic')
      break

    case 'startSyncCapture':
      await handleStartSyncCapture(tabId, sendResponse)
      break

    case 'processAudioChunk':
      processSyncAudioChunk(request.audioData, tabId)
      sendResponse({ ok: true })
      break

    case 'stopCapture':
      await handleStopCapture(tabId, sendResponse)
      break

    case 'clearTranscript':
      syncLastFrench[tabId] = ''
      syncLastEnglish[tabId] = ''
      delete syncLockedLang[tabId]
      chrome.runtime.sendMessage({
        action: 'clearTranscript',
        target: 'offscreen',
      })
      sendResponse({ success: true })
      break

    case 'setLangLock':
      if (request.locked && request.lang) {
        syncLockedLang[tabId] = request.lang
      } else {
        delete syncLockedLang[tabId]
      }
      // Forward to offscreen so classic mode honors the same lock
      chrome.runtime.sendMessage({
        action: 'setLangLock',
        locked: !!request.locked,
        lang: request.lang || null,
        target: 'offscreen',
      })
      sendResponse({ success: true })
      break

    case 'closeTranscriber':
      handleCloseTranscriber(tabId, sendResponse)
      break
  }
}

async function handleStartCapture(tabId, sendResponse) {
  try {
    // If a previous capture left an offscreen around (e.g. user toggled the
    // extension off and on quickly), force it shut so Chrome releases the
    // tab's stream handle before we ask for a new one. Without this we
    // hit "Cannot capture a tab with an active stream" because the old
    // capture is technically still being torn down.
    if (await hasOffscreenDocument()) {
      chrome.runtime.sendMessage({ action: 'stopCapture', target: 'offscreen' })
      await closeOffscreenDocument()
      await new Promise((r) => setTimeout(r, 300))
    }

    await setupOffscreenDocument()

    // tabCapture.getMediaStreamId can briefly fail with "active stream"
    // even after the offscreen is destroyed — Chrome hasn't released the
    // tab's stream handle yet. Retry with longer backoff before giving up.
    let streamId = null
    let lastErr = null
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        streamId = await chrome.tabCapture.getMediaStreamId({
          targetTabId: tabId,
        })
        break
      } catch (e) {
        lastErr = e
        console.warn(`[Background] tabCapture attempt ${attempt + 1} failed:`, e.message)
        await new Promise((r) => setTimeout(r, 500))
      }
    }

    if (!streamId) throw lastErr || new Error('Failed to acquire tab stream')

    console.log('[Background] Got stream ID for tab', tabId)

    chrome.runtime.sendMessage({
      action: 'startCapture',
      streamId: streamId,
      tabId: tabId,
      target: 'offscreen',
    })

    const state = activeTranscribers.get(tabId) || {}
    state.isCapturing = true
    state.mode = 'classic'
    activeTranscribers.set(tabId, state)

    sendResponse({ success: true })
  } catch (e) {
    console.error('[Background] Failed to start capture:', e)
    sendResponse({ success: false, error: e.message })
  }
}

async function handleStartSyncCapture(tabId, sendResponse) {
  syncLastFrench[tabId] = ''
  syncLastEnglish[tabId] = ''

  const state = activeTranscribers.get(tabId) || {}
  state.isCapturing = true
  state.mode = 'sync'
  activeTranscribers.set(tabId, state)

  sendResponse({ success: true })
}

async function handleStopCapture(tabId, sendResponse) {
  const state = activeTranscribers.get(tabId)
  if (state?.mode === 'classic') {
    chrome.runtime.sendMessage({
      action: 'stopCapture',
      target: 'offscreen',
    })
  }

  if (state) {
    state.isCapturing = false
  }

  syncLastFrench[tabId] = ''
  syncLastEnglish[tabId] = ''
  delete syncLockedLang[tabId]

  sendResponse({ success: true })
}

function handleCloseTranscriber(tabId, sendResponse) {
  const state = activeTranscribers.get(tabId)
  if (state?.isCapturing && state?.mode === 'classic') {
    chrome.runtime.sendMessage({
      action: 'stopCapture',
      target: 'offscreen',
    })
  }

  delete syncLastFrench[tabId]
  delete syncLastEnglish[tabId]
  delete syncLockedLang[tabId]
  activeTranscribers.delete(tabId)

  cleanupClassic()

  sendResponse({ success: true })
}

function cleanupClassic() {
  const hasClassic = Array.from(activeTranscribers.values()).some(
    (s) => s.mode === 'classic' && s.isCapturing
  )
  if (!hasClassic && activeTranscribers.size === 0) {
    closeOffscreenDocument()
  }
}

// --- Sync mode audio processing (runs directly in background, no offscreen needed) ---

async function processSyncAudioChunk(audioData, tabId) {
  const state = activeTranscribers.get(tabId)
  if (!state || !state.isCapturing || state.mode !== 'sync') return

  try {
    const apiKey = GROQ_API_KEYS[syncKeyIndex]
    syncKeyIndex = (syncKeyIndex + 1) % GROQ_API_KEYS.length

    const blob = new Blob([new Uint8Array(audioData)], { type: 'audio/webm' })

    if (blob.size < 2000) return

    // Whisper prompt: hint first, context last — if Groq token-truncates,
    // the punctuation primer is the cheaper thing to lose.
    const prevSource = syncLastFrench[tabId] || ''
    let prompt = ''
    const detectedGuess = syncLockedLang[tabId] || null
    if (detectedGuess === 'ja') {
      prompt = 'おはようございます。今日はいい天気ですね。明日はどこへ行きますか？ '
    }
    const ctx = prevSource.slice(-180)
    if (ctx) {
      const trimmed = ctx.replace(/\s+\S*$/, '')
      if (trimmed && !/[.!?。]$/.test(trimmed)) prompt += trimmed + '.'
      else if (trimmed) prompt += trimmed
    }

    const formData = new FormData()
    formData.append('file', blob, 'audio.webm')
    formData.append('model', 'whisper-large-v3')
    formData.append('response_format', 'verbose_json')
    if (prompt) formData.append('prompt', prompt.slice(-224))

    const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: formData,
    })

    if (!response.ok) {
      if (response.status === 429) return
      throw new Error('Transcription failed: ' + response.status)
    }

    const result = await response.json()
    let text = result.text?.trim()

    // Whisper fires well-known hallucination phrases ("Subtitles by the
    // Amara.org community", "Thanks for watching", etc.) when the audio is
    // silent or unclear (music, applause, blank intro/outro). Use the
    // per-segment confidence metrics from verbose_json plus a small phrase
    // blocklist to drop those chunks before they pollute the transcript.
    if (isLikelyHallucination(result) || isKnownHallucination(text)) {
      console.log('[Background] Dropping hallucinated chunk:', text?.substring(0, 80))
      return
    }

    // If the user has locked a source language via the badge, force that.
    // Otherwise let Whisper's guess flow through so the badge can keep
    // tracking the audio until the user confirms.
    let detectedLang = null
    if (result.language) {
      const guessed =
        LANG_TO_CODE[result.language.toLowerCase()] || result.language.substring(0, 2).toLowerCase()
      detectedLang = syncLockedLang[tabId] || guessed
    } else if (syncLockedLang[tabId]) {
      detectedLang = syncLockedLang[tabId]
    }

    if (text) {
      // Deduplicate the overlap portion that Whisper re-transcribed because
      // we keep ~1.5s of audio as sliding-window overlap.
      text = deduplicateText(prevSource, text)

      if (text) {
        syncLastFrench[tabId] = prevSource + text + ' '

        chrome.tabs
          .sendMessage(tabId, {
            action: 'updateFrench',
            text: syncLastFrench[tabId],
            langCode: detectedLang,
          })
          .catch(() => {})

        if (detectedLang && detectedLang !== 'en') {
          translateSyncText(text, detectedLang, tabId, prevSource)
        }
      }
    }
  } catch (e) {
    console.error('[Background] Sync chunk error:', e)
  }
}

async function translateSyncText(text, sourceLang, tabId, prevSource) {
  try {
    // Pass a wider window of previous source text so the translator has
    // enough context to disambiguate pronouns and fragmented speech.
    // deduplicateText() strips the repeated portion off the result before
    // it gets appended to the cumulative English.
    const context = (prevSource || '').slice(-600).trim()
    const fullText = context ? context + ' ' + text : text
    const url = `${GAS_URL}?text=${encodeURIComponent(fullText)}&source=${sourceLang}&target=en`

    const response = await fetch(url)
    if (!response.ok) throw new Error('Translation failed: ' + response.status)

    let englishText = await response.text()
    try {
      const parsed = JSON.parse(englishText)
      if (typeof parsed === 'string') englishText = parsed
    } catch (e) {}

    if (englishText?.trim()) {
      englishText = deduplicateText(syncLastEnglish[tabId] || '', englishText.trim())

      if (englishText) {
        syncLastEnglish[tabId] = (syncLastEnglish[tabId] || '') + englishText + ' '

        chrome.tabs
          .sendMessage(tabId, {
            action: 'updateEnglish',
            text: syncLastEnglish[tabId],
            targetLangCode: 'en',
          })
          .catch(() => {})
      }
    }
  } catch (e) {
    console.error('[Background] Sync translation error:', e)
  }
}

function deduplicateText(prevText, newText) {
  if (!prevText || !newText) return newText

  const prevWords = prevText.toLowerCase().split(/\s+/)
  const newWords = newText.split(/\s+/)
  const newWordsLower = newText.toLowerCase().split(/\s+/)

  // Probe up to 12 words of overlap — sliding-window chunks can re-transcribe
  // a longer tail than the old 3s fixed chunks did.
  for (let overlap = Math.min(12, prevWords.length, newWords.length); overlap >= 1; overlap--) {
    const prevEnd = prevWords.slice(-overlap)
    const newStart = newWordsLower.slice(0, overlap)
    if (prevEnd.join(' ') === newStart.join(' ')) {
      return newWords.slice(overlap).join(' ')
    }
  }
  return newText
}

// ── Whisper hallucination filtering (mirrors offscreen.js) ──
// verbose_json gives per-segment no_speech_prob (silent audio), avg_logprob
// (model confidence), and compression_ratio (repetitive output). Whisper
// fires the same handful of well-known phrases when audio is unclear, so we
// also blocklist the worst offenders explicitly.

const NO_SPEECH_THRESHOLD = 0.6
const LOW_CONFIDENCE_THRESHOLD = -0.8
const COMPRESSION_THRESHOLD = 2.4

const HALLUCINATION_PATTERNS = [
  /\bsubtitles?\s+by\s+(the\s+)?(amara\.org\s+)?community\b/i,
  // Only the Amara phrase — user confirmed everything else is fine.
]

function isLikelyHallucination(result) {
  const segments = result?.segments
  if (!Array.isArray(segments) || segments.length === 0) return false

  let noSpeechSum = 0
  let logProbSum = 0
  let compressionSum = 0
  let noSpeechCount = 0
  let logProbCount = 0
  let compressionCount = 0

  for (const seg of segments) {
    if (typeof seg.no_speech_prob === 'number') {
      noSpeechSum += seg.no_speech_prob
      noSpeechCount++
    }
    if (typeof seg.avg_logprob === 'number') {
      logProbSum += seg.avg_logprob
      logProbCount++
    }
    if (typeof seg.compression_ratio === 'number') {
      compressionSum += seg.compression_ratio
      compressionCount++
    }
  }

  if (noSpeechCount && noSpeechSum / noSpeechCount > NO_SPEECH_THRESHOLD) return true
  if (logProbCount && logProbSum / logProbCount < LOW_CONFIDENCE_THRESHOLD) return true
  if (compressionCount && compressionSum / compressionCount > COMPRESSION_THRESHOLD) return true
  return false
}

function isKnownHallucination(text) {
  if (!text) return false
  return HALLUCINATION_PATTERNS.some((p) => p.test(text))
}

// Clean up when tabs are closed
chrome.tabs.onRemoved.addListener((tabId) => {
  if (activeTranscribers.has(tabId)) {
    const state = activeTranscribers.get(tabId)
    if (state.isCapturing && state.mode === 'classic') {
      chrome.runtime.sendMessage({
        action: 'stopCapture',
        target: 'offscreen',
      })
    }
    delete syncLastFrench[tabId]
    delete syncLastEnglish[tabId]
    delete syncLockedLang[tabId]
    activeTranscribers.delete(tabId)

    cleanupClassic()
  }
})

// Clean up when extension is suspended
chrome.runtime.onSuspend.addListener(() => {
  console.log('[Background] Extension suspended')
  closeOffscreenDocument()
  activeTranscribers.clear()
})
