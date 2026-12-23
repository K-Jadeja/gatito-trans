// Offscreen document - Handles audio capture in isolated context
// This runs in a separate hidden document with full extension permissions
// Keys and URLs loaded from config.js

let isCapturing = false
let mediaStream = null
let mediaRecorder = null
let chunkCount = 0
let currentKeyIndex = 0
let lastFrenchContext = ''
let lastEnglishContext = ''
let targetTabId = null
let flushInterval = null

// VAD + sliding window state
let audioContext = null
let analyser = null
let rmsBuffer = null
let chunkBuffer = [] // rolling queue of Blob slices, ~TIMESLICE_MS each
let lastSpeechAt = 0 // performance.now() of the most recent detected voice activity
let lastFlushAt = 0
let isProcessing = false
let pendingChunks = []

// Sliding window tuning — chosen so we don't cut mid-utterance and so each
// Whisper call has enough audio on either side to resolve phonemes.
const TIMESLICE_MS = 500
const MIN_BUFFER_MS = 2500 // wait for at least 2.5s of new audio before flushing
const MAX_BUFFER_MS = 7000 // hard cap — force flush if buffer grows this long
const MAX_INTERVAL_MS = 5500 // force flush at least this often even mid-speech
const OVERLAP_CHUNKS = 3 // keep last 1.5s as overlap into the next chunk
const SILENCE_THRESHOLD = 0.012 // RMS below this counts as silence
const MIN_SILENCE_MS = 550 // silence must last this long to trigger a flush

const LANG_TO_CODE = {
  english: 'en', french: 'fr', spanish: 'es', german: 'de',
  italian: 'it', portuguese: 'pt', japanese: 'ja', korean: 'ko',
  chinese: 'zh', russian: 'ru', arabic: 'ar', hindi: 'hi',
  dutch: 'nl', polish: 'pl', turkish: 'tr', swedish: 'sv',
  norwegian: 'no', danish: 'da', finnish: 'fi', czech: 'cs',
  greek: 'el', hebrew: 'he', hungarian: 'hu', thai: 'th',
  vietnamese: 'vi', indonesian: 'id', ukrainian: 'uk', romanian: 'ro',
}
const TARGET_LANG = 'en'
let detectedLang = null
let lockedLang = null // user-pinned source language; overrides Whisper's guess

console.log('[Offscreen] Document loaded')

// Listen for messages from background
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  console.log('[Offscreen] Received:', request.action)

  // Only handle messages meant for offscreen
  if (request.target !== 'offscreen') return

  switch (request.action) {
    case 'startCapture':
      targetTabId = request.tabId
      startCapture(request.streamId)
      break

    case 'stopCapture':
      stopCapture()
      break

    case 'clearTranscript':
      lastFrenchContext = ''
      lastEnglishContext = ''
      chunkCount = 0
      detectedLang = null
      lockedLang = null
      chunkBuffer = []
      pendingChunks = []
      break

    case 'setLangLock':
      lockedLang = request.locked ? request.lang : null
      if (lockedLang) detectedLang = lockedLang
      break
  }
})

async function startCapture(streamId) {
  console.log('[Offscreen] Starting capture with stream ID:', streamId?.substring(0, 20))

  if (isCapturing) {
    console.log('[Offscreen] Already capturing')
    return
  }

  // Reset state for a new capture session so a previous song's locked
  // language doesn't leak into the next one.
  lockedLang = null
  detectedLang = null
  lastFrenchContext = ''
  lastEnglishContext = ''
  chunkCount = 0
  chunkBuffer = []
  pendingChunks = []
  isProcessing = false
  lastSpeechAt = 0
  lastFlushAt = 0

  try {
    // Capture audio using the stream ID
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
        },
      },
    })

    console.log('[Offscreen] Got media stream')

    // Audio context for passthrough + VAD
    audioContext = new AudioContext()
    const source = audioContext.createMediaStreamSource(mediaStream)
    const destination = audioContext.createMediaStreamDestination()
    source.connect(destination)
    source.connect(audioContext.destination) // passthrough to speakers

    analyser = audioContext.createAnalyser()
    analyser.fftSize = 512
    analyser.smoothingTimeConstant = 0.4
    source.connect(analyser) // tap for VAD — does not affect playback
    rmsBuffer = new Uint8Array(analyser.fftSize)
    console.log('[Offscreen] Audio passthrough + VAD enabled')

    // Recorder — continuous; we slice on silence instead of fixed intervals
    mediaRecorder = new MediaRecorder(mediaStream, {
      mimeType: 'audio/webm;codecs=opus',
    })

    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size === 0) return
      chunkBuffer.push(e.data)

      const rms = getCurrentRMS()
      if (rms >= SILENCE_THRESHOLD) lastSpeechAt = performance.now()

      evaluateFlush()
    }

    mediaRecorder.start(TIMESLICE_MS)
    isCapturing = true

    // Periodic evaluator covers the case where ondataavailable hasn't fired
    // in a while (silence produces no chunks) but we still need to enforce
    // MAX_INTERVAL_MS.
    flushInterval = setInterval(evaluateFlush, 400)

    console.log('[Offscreen] Capture started successfully')
  } catch (err) {
    console.error('[Offscreen] Failed to start capture:', err)
    isCapturing = false

    chrome.runtime.sendMessage({
      action: 'captureError',
      error: err.message,
      tabId: targetTabId,
    })
  }
}

function stopCapture() {
  console.log('[Offscreen] Stopping capture...')
  isCapturing = false

  if (flushInterval) {
    clearInterval(flushInterval)
    flushInterval = null
  }

  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    try {
      mediaRecorder.stop()
    } catch (e) {}
  }

  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop())
    mediaStream = null
  }

  if (audioContext) {
    try {
      audioContext.close()
    } catch (e) {}
    audioContext = null
    analyser = null
    rmsBuffer = null
  }

  chunkBuffer = []
  pendingChunks = []

  console.log('[Offscreen] Capture stopped')
}

// ── VAD + sliding window ──

function getCurrentRMS() {
  if (!analyser || !rmsBuffer) return 1
  analyser.getByteTimeDomainData(rmsBuffer)
  let sum = 0
  for (let i = 0; i < rmsBuffer.length; i++) {
    const v = (rmsBuffer[i] - 128) / 128
    sum += v * v
  }
  return Math.sqrt(sum / rmsBuffer.length)
}

function evaluateFlush() {
  if (!isCapturing || chunkBuffer.length === 0) return

  const bufferMs = chunkBuffer.length * TIMESLICE_MS
  if (bufferMs < MIN_BUFFER_MS) return

  const now = performance.now()
  const rms = getCurrentRMS()
  const silentFor = rms < SILENCE_THRESHOLD ? now - lastSpeechAt : 0

  const endOfSpeech = silentFor >= MIN_SILENCE_MS
  const bufferTooLong = bufferMs >= MAX_BUFFER_MS
  const intervalExceeded = now - lastFlushAt >= MAX_INTERVAL_MS

  if (endOfSpeech || bufferTooLong || intervalExceeded) {
    flushBuffer()
  }
}

function flushBuffer() {
  // Need strictly more than the overlap so the next chunk has audio to
  // inherit; otherwise keep accumulating.
  if (chunkBuffer.length <= OVERLAP_CHUNKS) return

  const toProcess = chunkBuffer.slice(0, chunkBuffer.length - OVERLAP_CHUNKS)
  const toRetain = chunkBuffer.slice(chunkBuffer.length - OVERLAP_CHUNKS)

  chunkBuffer = toRetain
  lastFlushAt = performance.now()

  const blob = new Blob(toProcess, { type: 'audio/webm' })
  if (blob.size > 2000) {
    pendingChunks.push(blob)
    processQueue()
  }
}

async function processQueue() {
  if (isProcessing) return
  while (pendingChunks.length > 0 && isCapturing) {
    isProcessing = true
    const blob = pendingChunks.shift()
    try {
      await processChunk(blob, ++chunkCount)
    } catch (e) {
      console.error('[Offscreen] Chunk processing threw:', e)
    }
    isProcessing = false
  }
}

async function processChunk(blob, chunkId) {
  console.log('[Offscreen] Processing chunk', chunkId, 'size', blob.size)

  try {
    // Rotate API keys
    const apiKey = GROQ_API_KEYS[currentKeyIndex]
    currentKeyIndex = (currentKeyIndex + 1) % GROQ_API_KEYS.length

    // Whisper prompt: bias toward punctuated output and pin the language.
    // Hint first, context last — if Groq token-truncates, the older
    // punctuation primer is the cheaper thing to lose.
    let prompt = ''
    if (detectedLang === 'ja') {
      prompt = 'おはようございます。今日はいい天気ですね。明日はどこへ行きますか？ '
    }
    const ctx = lastFrenchContext.slice(-180)
    if (ctx) {
      const trimmed = ctx.replace(/\s+\S*$/, '')
      if (trimmed && !/[.!?。]$/.test(trimmed)) prompt += trimmed + '.'
      else if (trimmed) prompt += trimmed
    }

    const formData = new FormData()
    formData.append('file', new File([blob], 'audio.webm', { type: 'audio/webm' }))
    formData.append('model', 'whisper-large-v3')
    formData.append('response_format', 'verbose_json')
    if (prompt) formData.append('prompt', prompt.slice(-224))

    const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: formData,
    })

    if (!response.ok) {
      if (response.status === 429) {
        console.log('[Offscreen] Rate limited, will retry next chunk')
        return
      }
      throw new Error('Transcription failed: ' + response.status)
    }

    const result = await response.json()
    let frenchText = result.text?.trim()

    // Whisper fires well-known hallucination phrases ("Subtitles by the
    // Amara.org community", "Thanks for watching", etc.) when the audio is
    // silent or unclear (music, applause, blank intro/outro). Use the
    // per-segment confidence metrics from verbose_json plus a small phrase
    // blocklist to drop those chunks before they pollute the transcript.
    if (isLikelyHallucination(result) || isKnownHallucination(frenchText)) {
      console.log('[Offscreen] Dropping hallucinated chunk:', frenchText?.substring(0, 80))
      return
    }

    // If the user has locked a source language via the badge, force that.
    // Otherwise let Whisper's guess flow through so the badge can keep
    // tracking the audio until the user confirms.
    if (result.language) {
      const guessed =
        LANG_TO_CODE[result.language.toLowerCase()] || result.language.substring(0, 2).toLowerCase()
      detectedLang = lockedLang || guessed
    }

    if (frenchText) {
      const prevSource = lastFrenchContext
      // Deduplicate the overlap portion that Whisper re-transcribed because
      // we keep ~1.5s of audio as sliding-window overlap.
      frenchText = deduplicateText(prevSource, frenchText)

      if (frenchText) {
        lastFrenchContext = prevSource + frenchText + ' '

        chrome.runtime.sendMessage({
          action: 'transcriptionComplete',
          french: lastFrenchContext,
          langCode: detectedLang,
          tabId: targetTabId,
        })

        if (detectedLang !== TARGET_LANG) {
          translateText(frenchText, detectedLang || 'auto', prevSource)
        }
      }
    }
  } catch (e) {
    console.error('[Offscreen] Chunk processing error:', e)
  }
}

async function translateText(text, sourceLang = 'auto', prevSource) {
  console.log('[Offscreen] Translating:', text.substring(0, 50) + '...')

  try {
    // Pass a wider window of previous source text so the translator has
    // enough context to disambiguate pronouns and fragmented speech.
    // deduplicateText() strips the repeated portion off the result before
    // it gets appended to the cumulative English.
    const context = (prevSource || '').slice(-600).trim()
    const fullText = context ? context + ' ' + text : text
    const url = `${GAS_URL}?text=${encodeURIComponent(fullText)}&source=${sourceLang}&target=${TARGET_LANG}`
    console.log('[Offscreen] GAS URL:', url.substring(0, 100) + '...')

    const response = await fetch(url)
    console.log('[Offscreen] GAS response status:', response.status)

    if (!response.ok) throw new Error('Translation failed: ' + response.status)

    let englishText = await response.text()
    try {
      const parsed = JSON.parse(englishText)
      if (typeof parsed === 'string') englishText = parsed
    } catch (e) {}

    console.log('[Offscreen] Raw translation:', englishText.substring(0, 100))

    if (englishText?.trim()) {
      englishText = englishText.trim()
      englishText = deduplicateText(lastEnglishContext, englishText)

      if (englishText) {
        lastEnglishContext += englishText + ' '
        console.log('[Offscreen] Sending translation, length:', lastEnglishContext.length)

        chrome.runtime.sendMessage({
          action: 'translationComplete',
          english: lastEnglishContext,
          targetLangCode: TARGET_LANG,
          tabId: targetTabId,
        })
        console.log('[Offscreen] Translation sent to background')
      } else {
        console.log('[Offscreen] Translation deduplicated to empty')
      }
    } else {
      console.log('[Offscreen] Translation empty or whitespace')
    }
  } catch (e) {
    console.error('[Offscreen] Translation error:', e)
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

// ── Whisper hallucination filtering ──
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

// ── Wrong-script filter ──
// When the source audio is unclear, Whisper sometimes mixes scripts in one
// chunk (e.g. Japanese kanji next to Italian/English words). The NMT then
// fails to translate the foreign-script characters and they leak through
// into the English line. If the chunk is mostly in a script that doesn't
// match the locked/detected language, drop it as a hallucination.
const SCRIPT_RANGES = {
  ja: /[\u3040-\u309f\u30a0-\u30ff\u4e00-\u9fff]/g,
  ko: /[\uac00-\ud7af\u1100-\u11ff]/g,
  zh: /[\u4e00-\u9fff]/g,
  ru: /[\u0400-\u04ff]/g,
  ar: /[\u0600-\u06ff]/g,
  hi: /[\u0900-\u097f]/g,
  th: /[\u0e00-\u0e7f]/g,
  el: /[\u0370-\u03ff]/g,
  he: /[\u0590-\u05ff]/g,
}
// Latin-based langs share the Latin script
const LATIN_PATTERN = /[a-zA-Z\u00c0-\u024f]/g
const LATIN_LANGS = new Set([
  'en', 'fr', 'es', 'de', 'it', 'pt', 'nl', 'pl', 'sv',
  'no', 'da', 'fi', 'cs', 'hu', 'ro', 'id', 'vi', 'tr',
  'uk',
])

function isMostlyCorrectScript(text, lang) {
  if (!lang || !text) return true
  const pattern = LATIN_LANGS.has(lang) ? LATIN_PATTERN : SCRIPT_RANGES[lang]
  if (!pattern) return true
  // Strip whitespace + punctuation; only the meaningful content matters.
  const significant = text.replace(/[\s\p{P}]/gu, '')
  if (significant.length < 4) return true // too short to judge

  const matches = significant.match(pattern) || []
  return matches.length / significant.length > 0.4
}
