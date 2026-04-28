// Content script - UI only (runs in extension context)
// All capture logic is in offscreen document

;(function () {
  'use strict'

  if (document.getElementById('tab-transcriber-root')) {
    return
  }

  // Create UI
  const root = document.createElement('div')
  root.id = 'tab-transcriber-root'

  root.innerHTML = `
    <div id="tsc-card">
      <div id="tsc-body">
        <div id="tsc-recog" class="tsc-line">
          <span class="tsc-lang" id="tsc-source-lang">··</span>
          <span class="tsc-text tsc-placeholder">Click Start to begin transcription…</span>
        </div>
        <div class="tsc-divider"></div>
        <div id="tsc-trans" class="tsc-line">
          <span class="tsc-lang" id="tsc-target-lang">EN</span>
          <span class="tsc-text tsc-placeholder">Translation will appear here</span>
        </div>
      </div>

      <div id="tsc-controls">
        <div id="tsc-status">
          <span id="tsc-dot"></span>
          <span id="tsc-status-text">Ready</span>
        </div>
        <div class="tsc-btn-group">
          <button id="tsc-start">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><polygon points="2,0 14,7 2,14"/></svg>
            Start
          </button>
          <button id="tsc-stop" disabled>
            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><rect x="1" y="1" width="12" height="12" rx="2"/></svg>
            Stop
          </button>
          <button id="tsc-clear">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round">
              <path d="M2 4h10M5 4V2.5a.5.5 0 01.5-.5h3a.5.5 0 01.5.5V4M3.5 4l.5 8.5a1 1 0 001 .5h4a1 1 0 001-.5L10.5 4"/>
            </svg>
          </button>
        </div>
        <button id="tsc-close" aria-label="Close">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path d="M1 1L13 13M13 1L1 13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
        </button>
      </div>
    </div>
  `

  const style = document.createElement('style')
  style.textContent = `
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600&display=swap');

    #tab-transcriber-root {
      position: fixed;
      bottom: 24px;
      left: 50%;
      transform: translateX(-50%);
      width: min(680px, calc(100% - 48px));
      z-index: 2147483647;
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
      animation: tsc-enter 0.4s cubic-bezier(0.16, 1, 0.3, 1);
    }

    @keyframes tsc-enter {
      from { opacity: 0; transform: translateX(-50%) translateY(20px); }
      to { opacity: 1; transform: translateX(-50%) translateY(0); }
    }

    #tsc-card {
      background: linear-gradient(180deg, rgba(32, 33, 36, 0.94) 0%, rgba(22, 23, 26, 0.97) 100%);
      backdrop-filter: saturate(180%) blur(40px);
      -webkit-backdrop-filter: saturate(180%) blur(40px);
      border-radius: 16px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      box-shadow:
        0 24px 80px rgba(0, 0, 0, 0.5),
        0 0 0 1px rgba(0, 0, 0, 0.3),
        inset 0 1px 0 rgba(255, 255, 255, 0.06);
      overflow: hidden;
    }

    #tsc-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: rgba(255, 255, 255, 0.2);
      transition: all 0.3s ease;
    }

    #tsc-dot.live {
      background: #30d158;
      box-shadow: 0 0 8px rgba(48, 209, 88, 0.6);
      animation: tsc-pulse 2s ease-in-out infinite;
    }

    @keyframes tsc-pulse {
      0%, 100% { box-shadow: 0 0 8px rgba(48, 209, 88, 0.4); }
      50% { box-shadow: 0 0 16px rgba(48, 209, 88, 0.7); }
    }

    /* Body */
    #tsc-body {
      padding: 16px 20px 20px;
    }

    .tsc-line {
      display: flex;
      align-items: flex-start;
      gap: 12px;
      padding: 6px 0;
    }

    .tsc-lang {
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 20px;
      border-radius: 4px;
      font-size: 9px;
      font-weight: 600;
      letter-spacing: 0.8px;
      margin-top: 4px;
    }

    #tsc-recog .tsc-lang {
      background: rgba(255, 255, 255, 0.1);
      color: rgba(255, 255, 255, 0.7);
    }

    #tsc-trans .tsc-lang {
      background: rgba(100, 160, 255, 0.12);
      color: rgba(140, 180, 255, 0.8);
    }

    .tsc-text {
      flex: 1;
      line-height: 1.55;
      transition: color 0.2s ease;
    }

    #tsc-recog .tsc-text {
      color: #f5f5f7;
      font-size: 19px;
      font-weight: 400;
      letter-spacing: -0.01em;
    }

    #tsc-trans .tsc-text {
      color: rgba(255, 255, 255, 0.45);
      font-size: 14px;
      font-weight: 300;
      letter-spacing: 0.01em;
    }

    .tsc-placeholder {
      color: rgba(255, 255, 255, 0.15) !important;
      font-style: normal !important;
    }

    .tsc-lang-pop {
      animation: tsc-lang-pop 0.3s cubic-bezier(0.16, 1, 0.3, 1);
    }

    @keyframes tsc-lang-pop {
      0% { transform: scale(0.6); opacity: 0; }
      100% { transform: scale(1); opacity: 1; }
    }

    .tsc-line {
      max-height: 80px;
      overflow-y: auto;
      scrollbar-width: thin;
      scrollbar-color: rgba(255, 255, 255, 0.08) transparent;
    }

    .tsc-line::-webkit-scrollbar { width: 3px; }
    .tsc-line::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.08); border-radius: 3px; }

    .tsc-divider {
      height: 1px;
      background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.06), transparent);
      margin: 8px 0;
    }

    /* Controls */
    #tsc-controls {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 14px;
      border-top: 1px solid rgba(255, 255, 255, 0.05);
      background: rgba(0, 0, 0, 0.15);
    }

    #tsc-status {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 10px;
      font-weight: 500;
      color: rgba(255, 255, 255, 0.4);
      letter-spacing: 0.3px;
      text-transform: uppercase;
      flex-shrink: 0;
    }

    .tsc-btn-group {
      display: flex;
      gap: 6px;
      flex: 1;
      justify-content: center;
    }

    #tsc-controls button {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 6px 14px;
      border: none;
      border-radius: 8px;
      cursor: pointer;
      font-size: 11px;
      font-weight: 500;
      font-family: inherit;
      letter-spacing: 0.2px;
      transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
    }

    #tsc-close {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 26px;
      height: 26px;
      padding: 0;
      border: none;
      border-radius: 7px;
      background: transparent;
      color: rgba(255, 255, 255, 0.55);
      cursor: pointer;
      transition: all 0.2s ease;
      flex-shrink: 0;
    }

    #tsc-close:hover {
      background: rgba(255, 255, 255, 0.08);
      color: #fff;
    }

    #tsc-controls button:disabled {
      opacity: 0.25;
      cursor: not-allowed;
      transform: none !important;
    }

    #tsc-controls button:not(:disabled):hover {
      transform: translateY(-1px);
    }

    #tsc-controls button:not(:disabled):active {
      transform: scale(0.96) translateY(0);
    }

    #tsc-start {
      background: linear-gradient(135deg, #30d158, #28a745);
      color: white;
      box-shadow: 0 2px 12px rgba(48, 209, 88, 0.25);
    }

    #tsc-start:not(:disabled):hover {
      box-shadow: 0 4px 20px rgba(48, 209, 88, 0.35);
    }

    #tsc-stop {
      background: linear-gradient(135deg, #ff453a, #d93025);
      color: white;
      box-shadow: 0 2px 12px rgba(255, 69, 58, 0.2);
    }

    #tsc-stop:not(:disabled):hover {
      box-shadow: 0 4px 20px rgba(255, 69, 58, 0.3);
    }

    #tsc-clear {
      background: rgba(255, 255, 255, 0.06);
      color: rgba(255, 255, 255, 0.5);
      padding: 6px 8px;
    }

    #tsc-clear:not(:disabled):hover {
      background: rgba(255, 255, 255, 0.1);
      color: rgba(255, 255, 255, 0.8);
    }
  `

  document.head.appendChild(style)
  document.body.appendChild(root)

  // Get elements
  const recogText = document.querySelector('#tsc-recog .tsc-text')
  const transText = document.querySelector('#tsc-trans .tsc-text')
  const startBtn = document.getElementById('tsc-start')
  const stopBtn = document.getElementById('tsc-stop')
  const clearBtn = document.getElementById('tsc-clear')
  const closeBtn = document.getElementById('tsc-close')
  const dot = document.getElementById('tsc-dot')
  const statusText = document.getElementById('tsc-status-text')
  const sourceLangEl = document.getElementById('tsc-source-lang')
  const targetLangEl = document.getElementById('tsc-target-lang')
  let lastSourceLang = null

  function setLive(live) {
    dot.classList.toggle('live', live)
    statusText.textContent = live ? 'Listening' : 'Ready'
  }

  // Button handlers
  startBtn.onclick = () => {
    console.log('[Content] Start clicked')
    startBtn.disabled = true

    chrome.runtime.sendMessage({ action: 'startCapture' }, (response) => {
      console.log('[Content] Start response:', response)
      if (response?.success) {
        stopBtn.disabled = false
        setLive(true)
      } else {
        startBtn.disabled = false
        alert('Failed to start: ' + (response?.error || 'Unknown error'))
      }
    })
  }

  stopBtn.onclick = () => {
    console.log('[Content] Stop clicked')
    chrome.runtime.sendMessage({ action: 'stopCapture' }, (response) => {
      startBtn.disabled = false
      stopBtn.disabled = true
      setLive(false)
    })
  }

  clearBtn.onclick = () => {
    recogText.textContent = ''
    recogText.classList.add('tsc-placeholder')
    recogText.textContent = 'Click Start to begin transcription…'
    transText.textContent = ''
    transText.classList.add('tsc-placeholder')
    transText.textContent = 'Translation will appear here'
    chrome.runtime.sendMessage({ action: 'clearTranscript' })
  }

  closeBtn.onclick = () => {
    console.log('[Content] Close clicked')
    root.style.animation = 'tsc-exit 0.25s cubic-bezier(0.16, 1, 0.3, 1) forwards'
    chrome.runtime.sendMessage({ action: 'closeTranscriber' })
    setTimeout(() => { root.remove(); style.remove() }, 250)
  }

  // Exit animation
  const exitStyle = document.createElement('style')
  exitStyle.textContent = `
    @keyframes tsc-exit {
      to { opacity: 0; transform: translateX(-50%) translateY(16px) scale(0.97); }
    }
  `
  document.head.appendChild(exitStyle)

  // Listen for updates from background (forwarded from offscreen)
  chrome.runtime.onMessage.addListener((request) => {
    console.log('[Content] Received:', request.action)

    switch (request.action) {
      case 'updateFrench':
        recogText.classList.remove('tsc-placeholder')
        recogText.textContent = request.text
        recogText.scrollTop = recogText.scrollHeight
        if (request.langCode && request.langCode !== lastSourceLang) {
          lastSourceLang = request.langCode
          sourceLangEl.textContent = request.langCode.toUpperCase()
          sourceLangEl.classList.remove('tsc-lang-pop')
          void sourceLangEl.offsetWidth
          sourceLangEl.classList.add('tsc-lang-pop')
        }
        break
      case 'updateEnglish':
        transText.classList.remove('tsc-placeholder')
        transText.textContent = request.text
        transText.scrollTop = transText.scrollHeight
        if (request.targetLangCode) {
          targetLangEl.textContent = request.targetLangCode.toUpperCase()
        }
        break
      case 'closeTranscriber':
        root.remove()
        style.remove()
        exitStyle.remove()
        break
      case 'captureError':
        console.error('[Content] Capture error:', request.error)
        startBtn.disabled = false
        stopBtn.disabled = true
        setLive(false)
        break
    }
  })

  console.log('[Content] Transcriber UI ready')
})()
