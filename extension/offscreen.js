// Offscreen document - Handles audio capture in isolated context
// This runs in a separate hidden document with full extension permissions
// Keys and URLs loaded from config.js

let isCapturing = false
let mediaStream = null
let mediaRecorder = null
let audioChunks = []
let chunkCount = 0
let currentKeyIndex = 0
let lastFrenchContext = ''
let lastEnglishContext = ''
let targetTabId = null
let recordInterval = null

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

    // Create audio context to pass through audio so user can hear it
    const audioContext = new AudioContext()
    const source = audioContext.createMediaStreamSource(mediaStream)
    const destination = audioContext.createMediaStreamDestination()
    source.connect(destination)
    source.connect(audioContext.destination) // Connect to speakers
    console.log('[Offscreen] Audio passthrough enabled')

    // Setup recorder
    mediaRecorder = new MediaRecorder(mediaStream, {
      mimeType: 'audio/webm;codecs=opus',
    })

    audioChunks = []

    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) {
        audioChunks.push(e.data)
      }
    }

    mediaRecorder.onstop = () => {
      if (audioChunks.length > 0 && isCapturing) {
        const blob = new Blob(audioChunks, { type: 'audio/webm' })
        audioChunks = []

        if (blob.size > 2000) {
          processChunk(blob, ++chunkCount)
        }

        // Start next recording
        if (isCapturing && mediaRecorder && mediaRecorder.state === 'inactive') {
          try {
            mediaRecorder.start()
          } catch (e) {
            console.error('[Offscreen] Failed to restart recorder:', e)
          }
        }
      }
    }

    // Start recording
    mediaRecorder.start()
    isCapturing = true

    // Record chunks every 3 seconds
    recordInterval = setInterval(() => {
      if (isCapturing && mediaRecorder && mediaRecorder.state === 'recording') {
        try {
          mediaRecorder.stop()
        } catch (e) {
          console.error('[Offscreen] Failed to stop recorder:', e)
        }
      }
    }, 3000)

    console.log('[Offscreen] Capture started successfully')
  } catch (err) {
    console.error('[Offscreen] Failed to start capture:', err)
    isCapturing = false

    // Notify background of error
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

  if (recordInterval) {
    clearInterval(recordInterval)
    recordInterval = null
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

  console.log('[Offscreen] Capture stopped')
}

async function processChunk(blob, chunkId) {
  console.log('[Offscreen] Processing chunk', chunkId)

  try {
    // Rotate API keys
    const apiKey = GROQ_API_KEYS[currentKeyIndex]
    currentKeyIndex = (currentKeyIndex + 1) % GROQ_API_KEYS.length

    // Create form data
    const formData = new FormData()
    formData.append('file', new File([blob], 'audio.webm', { type: 'audio/webm' }))
    formData.append('model', 'whisper-large-v3')
    formData.append('response_format', 'verbose_json')
    if (lastFrenchContext) {
      formData.append('prompt', lastFrenchContext.slice(-224))
    }

    // Transcribe with Groq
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
      // Deduplicate
      frenchText = deduplicateText(prevSource, frenchText)

      if (frenchText) {
        lastFrenchContext = prevSource + frenchText + ' '

        // Send to background to forward to content script
        chrome.runtime.sendMessage({
          action: 'transcriptionComplete',
          french: lastFrenchContext,
          langCode: detectedLang,
          tabId: targetTabId,
        })

        // Translate (skip if source is already the target language)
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
    // Prepend the last chunk of previous source text as context so the
    // translator can disambiguate pronouns, references, and fragmented
    // speech. deduplicateText() will strip the repeated portion off the
    // result before it gets appended to the cumulative English.
    const context = (prevSource || '').slice(-300).trim()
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

      // Deduplicate
      englishText = deduplicateText(lastEnglishContext, englishText)

      if (englishText) {
        lastEnglishContext += englishText + ' '
        console.log('[Offscreen] Sending translation, length:', lastEnglishContext.length)

        // Send to background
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

  for (let overlap = Math.min(5, prevWords.length, newWords.length); overlap >= 1; overlap--) {
    const prevEnd = prevWords.slice(-overlap)
    const newStart = newWordsLower.slice(0, overlap)
    if (prevEnd.join(' ') === newStart.join(' ')) {
      return newWords.slice(overlap).join(' ')
    }
  }
  return newText
}
