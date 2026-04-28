// Background service worker - Coordinates between content script and offscreen document

let offscreenDocumentPath = 'offscreen.html'
let creatingOffscreen = false
let activeTranscribers = new Map() // tabId -> { isCapturing, ... }

// Create offscreen document
async function setupOffscreenDocument() {
  if (creatingOffscreen) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    return setupOffscreenDocument()
  }

  creatingOffscreen = true

  try {
    // Check if exists
    if (await hasOffscreenDocument()) {
      creatingOffscreen = false
      return
    }

    // Create offscreen document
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
    // Close transcriber
    const state = activeTranscribers.get(tabId)

    if (state.isCapturing) {
      // Stop capture via offscreen
      chrome.runtime.sendMessage({
        action: 'stopCapture',
        target: 'offscreen',
      })
    }

    // Close UI
    try {
      await chrome.tabs.sendMessage(tabId, { action: 'closeTranscriber' })
    } catch (e) {}

    activeTranscribers.delete(tabId)

    // Close offscreen if no more active transcriptions
    if (activeTranscribers.size === 0) {
      await closeOffscreenDocument()
    }
  } else {
    // Inject transcriber UI
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tabId },
        files: ['content.js'],
      })

      activeTranscribers.set(tabId, { isCapturing: false })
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
    return true // Keep channel open for async response
  }

  // Handle messages from offscreen document
  if (request.action === 'transcriptionComplete' || request.action === 'translationComplete') {
    const tabId = request.tabId
    if (tabId && activeTranscribers.has(tabId)) {
      // Forward to content script
      chrome.tabs
        .sendMessage(tabId, {
          action: request.action === 'transcriptionComplete' ? 'updateFrench' : 'updateEnglish',
          text: request.french || request.english,
          ...(request.langCode && { langCode: request.langCode }),
          ...(request.targetLangCode && { targetLangCode: request.targetLangCode }),
        })
        .catch(() => {
          // Tab closed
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
      await handleStartCapture(tabId, sendResponse)
      break

    case 'stopCapture':
      await handleStopCapture(tabId, sendResponse)
      break

    case 'clearTranscript':
      chrome.runtime.sendMessage({
        action: 'clearTranscript',
        target: 'offscreen',
      })
      sendResponse({ success: true })
      break

    case 'closeTranscriber':
      const state = activeTranscribers.get(tabId)
      if (state?.isCapturing) {
        chrome.runtime.sendMessage({
          action: 'stopCapture',
          target: 'offscreen',
        })
      }
      activeTranscribers.delete(tabId)

      if (activeTranscribers.size === 0) {
        await closeOffscreenDocument()
      }
      sendResponse({ success: true })
      break
  }
}

async function handleStartCapture(tabId, sendResponse) {
  try {
    // Setup offscreen document
    await setupOffscreenDocument()

    // Get stream ID
    const streamId = await chrome.tabCapture.getMediaStreamId({
      targetTabId: tabId,
    })

    console.log('[Background] Got stream ID for tab', tabId)

    // Send to offscreen document
    chrome.runtime.sendMessage({
      action: 'startCapture',
      streamId: streamId,
      tabId: tabId,
      target: 'offscreen',
    })

    // Update state
    const state = activeTranscribers.get(tabId) || {}
    state.isCapturing = true
    activeTranscribers.set(tabId, state)

    sendResponse({ success: true })
  } catch (e) {
    console.error('[Background] Failed to start capture:', e)
    sendResponse({ success: false, error: e.message })
  }
}

async function handleStopCapture(tabId, sendResponse) {
  chrome.runtime.sendMessage({
    action: 'stopCapture',
    target: 'offscreen',
  })

  const state = activeTranscribers.get(tabId)
  if (state) {
    state.isCapturing = false
  }

  sendResponse({ success: true })
}

// Clean up when tabs are closed
chrome.tabs.onRemoved.addListener((tabId) => {
  if (activeTranscribers.has(tabId)) {
    const state = activeTranscribers.get(tabId)
    if (state.isCapturing) {
      chrome.runtime.sendMessage({
        action: 'stopCapture',
        target: 'offscreen',
      })
    }
    activeTranscribers.delete(tabId)

    if (activeTranscribers.size === 0) {
      closeOffscreenDocument()
    }
  }
})

// Clean up when extension is suspended
chrome.runtime.onSuspend.addListener(() => {
  console.log('[Background] Extension suspended')
  closeOffscreenDocument()
  activeTranscribers.clear()
})
