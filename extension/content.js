// Content script — Transcriber UI + SyncPlayer for delayed video playback
;(function () {
  'use strict'

  // ── Takeover cleanup ──
  // A previous IIFE may still be alive in this isolated world. Stop any
  // orphaned SyncPlayer so it doesn't keep muting the source video or
  // firing audio chunks into a stale background state, then strip the
  // leftover DOM before building a fresh UI.
  if (window.__tscSyncPlayer) {
    try {
      window.__tscSyncPlayer.stop()
    } catch (e) {}
  }
  window.__tscSyncPlayer = null

  document.querySelectorAll('video').forEach((v) => {
    if (v.style && v.style.zIndex === '2147483646') {
      try {
        v.pause()
        v.src = ''
        v.remove()
      } catch (e) {}
    }
  })

  const oldRoot = document.getElementById('tab-transcriber-root')
  if (oldRoot) oldRoot.remove()
  const oldStyle = document.getElementById('tab-transcriber-style')
  if (oldStyle) oldStyle.remove()

  // ══════════════════════════════════════════════════════════════════
  // STYLES
  // ══════════════════════════════════════════════════════════════════

  const style = document.createElement('style')
  style.id = 'tab-transcriber-style'
  style.textContent = `
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600&display=swap');

    #tab-transcriber-root {
      position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%);
      width: min(680px, calc(100% - 48px)); z-index: 2147483647;
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
      animation: tsc-enter 0.4s cubic-bezier(0.16, 1, 0.3, 1);
    }
    @keyframes tsc-enter {
      from { opacity: 0; transform: translateX(-50%) translateY(20px); }
      to { opacity: 1; transform: translateX(-50%) translateY(0); }
    }
    #tsc-card {
      background: linear-gradient(180deg, rgba(32,33,36,.94), rgba(22,23,26,.97));
      backdrop-filter: saturate(180%) blur(40px);
      -webkit-backdrop-filter: saturate(180%) blur(40px);
      border-radius: 16px; border: 1px solid rgba(255,255,255,.08);
      box-shadow: 0 24px 80px rgba(0,0,0,.5), 0 0 0 1px rgba(0,0,0,.3), inset 0 1px 0 rgba(255,255,255,.06);
      overflow: hidden;
      display: flex; flex-direction: column;
    }
    #tsc-dot { width:7px; height:7px; border-radius:50%; background:rgba(255,255,255,.2); transition:all .3s; }
    #tsc-dot.live { background:#30d158; box-shadow:0 0 8px rgba(48,209,88,.6); animation:tsc-pulse 2s ease-in-out infinite; }
    #tsc-dot.buffering { background:#ff9f0a; box-shadow:0 0 8px rgba(255,159,10,.6); animation:tsc-pulse 1s ease-in-out infinite; }
    @keyframes tsc-pulse { 0%,100%{box-shadow:0 0 8px rgba(48,209,88,.4)} 50%{box-shadow:0 0 16px rgba(48,209,88,.7)} }
    #tsc-body { padding: 16px 20px 20px; flex:1; overflow:hidden; min-height:0; display:flex; flex-direction:column; }
    .tsc-line { display:flex; align-items:flex-start; gap:12px; padding:6px 0; flex:1; min-height:80px; overflow:hidden; }
    .tsc-lang { flex-shrink:0; display:flex; align-items:center; justify-content:center; width:28px; height:20px; border-radius:4px; font-size:9px; font-weight:600; letter-spacing:.8px; margin-top:4px; }
    #tsc-recog .tsc-lang { background:rgba(255,255,255,.1); color:rgba(255,255,255,.7); cursor:pointer; transition:background .2s,color .2s; user-select:none; }
    #tsc-recog .tsc-lang:hover { background:rgba(255,255,255,.18); color:#fff; }
    #tsc-recog .tsc-lang.tsc-lang-locked { background:rgba(48,209,88,.18); color:#30d158; padding-left:6px; padding-right:7px; width:auto; min-width:28px; }
    #tsc-recog .tsc-lang.tsc-lang-locked:hover { background:rgba(48,209,88,.28); }
    #tsc-recog .tsc-lang .tsc-lock-icon { width:9px; height:9px; margin-right:4px; flex-shrink:0; }
    #tsc-trans .tsc-lang { background:rgba(100,160,255,.12); color:rgba(140,180,255,.8); }
    .tsc-text { flex:1; height:100%; line-height:1.55; transition:color .2s; display:block; overflow-y:auto; scrollbar-width:thin; scrollbar-color:rgba(255,255,255,.08) transparent; }
    .tsc-text::-webkit-scrollbar { width:3px; }
    .tsc-text::-webkit-scrollbar-thumb { background:rgba(255,255,255,.08); border-radius:3px; }
    #tsc-recog .tsc-text { color:#f5f5f7; font-size:19px; font-weight:400; letter-spacing:-.01em; }
    #tsc-trans .tsc-text { color:rgba(255,255,255,.45); font-size:14px; font-weight:300; letter-spacing:.01em; }
    .tsc-placeholder { color:rgba(255,255,255,.15) !important; font-style:normal !important; }
    .tsc-lang-pop { animation: tsc-lang-pop .3s cubic-bezier(.16,1,.3,1); }
    @keyframes tsc-lang-pop { 0%{transform:scale(.6);opacity:0} 100%{transform:scale(1);opacity:1} }
    .tsc-divider { height:1px; background:linear-gradient(90deg,transparent,rgba(255,255,255,.06),transparent); margin:8px 0; }
    #tsc-controls { display:flex; align-items:center; gap:10px; padding:10px 14px; border-top:1px solid rgba(255,255,255,.05); background:rgba(0,0,0,.15); }
    #tsc-status { display:flex; align-items:center; gap:6px; font-size:10px; font-weight:500; color:rgba(255,255,255,.4); letter-spacing:.3px; text-transform:uppercase; flex-shrink:0; }
    .tsc-btn-group { display:flex; gap:6px; flex:1; justify-content:center; }
    #tsc-controls button { display:inline-flex; align-items:center; gap:5px; padding:6px 14px; border:none; border-radius:8px; cursor:pointer; font-size:11px; font-weight:500; font-family:inherit; letter-spacing:.2px; transition:all .2s cubic-bezier(.16,1,.3,1); }
    #tsc-close { display:flex; align-items:center; justify-content:center; width:26px; height:26px; padding:0; border:none; border-radius:7px; background:transparent; color:rgba(255,255,255,.55); cursor:pointer; transition:all .2s; flex-shrink:0; }
    #tsc-close:hover { background:rgba(255,255,255,.08); color:#fff; }
    #tsc-controls button:disabled { opacity:.25; cursor:not-allowed; transform:none !important; }
    #tsc-controls button:not(:disabled):hover { transform:translateY(-1px); }
    #tsc-controls button:not(:disabled):active { transform:scale(.96) translateY(0); }
    #tsc-start { background:linear-gradient(135deg,#30d158,#28a745); color:#fff; box-shadow:0 2px 12px rgba(48,209,88,.25); }
    #tsc-start:not(:disabled):hover { box-shadow:0 4px 20px rgba(48,209,88,.35); }
    #tsc-stop { background:linear-gradient(135deg,#ff453a,#d93025); color:#fff; box-shadow:0 2px 12px rgba(255,69,58,.2); }
    #tsc-stop:not(:disabled):hover { box-shadow:0 4px 20px rgba(255,69,58,.3); }
    #tsc-clear { background:rgba(255,255,255,.06); color:rgba(255,255,255,.5); padding:6px 8px; }
    #tsc-clear:not(:disabled):hover { background:rgba(255,255,255,.1); color:rgba(255,255,255,.8); }
    #tsc-sync { background:rgba(48,209,88,.15); color:#30d158; padding:6px 8px; }
    #tsc-sync:not(:disabled):hover { background:rgba(48,209,88,.25); }
    #tsc-sync.tsc-sync-off { background:rgba(255,255,255,.06); color:rgba(255,255,255,.35); }
    #tsc-sync.tsc-sync-off:not(:disabled):hover { background:rgba(255,255,255,.1); }
    @keyframes tsc-exit { to { opacity:0; transform:translateX(-50%) translateY(16px) scale(.97); } }
    #tsc-drag {
      display: flex; align-items: center; justify-content: center;
      height: 18px; cursor: grab; color: rgba(255,255,255,.3);
      transition: color .2s;
    }
    #tsc-drag:hover { color: rgba(255,255,255,.75); }
    #tsc-drag:active { cursor: grabbing; }
    #tab-transcriber-root.tsc-dragging,
    #tab-transcriber-root.tsc-dragging * { cursor: grabbing !important; user-select: none; }
    #tsc-resize {
      position: absolute; top: 0; left: 0;
      width: 18px; height: 18px;
      cursor: nwse-resize;
      color: rgba(255,255,255,.35);
      display: flex; align-items: center; justify-content: center;
      transition: color .2s, background .2s;
      border-radius: 4px;
      z-index: 2;
    }
    #tsc-resize:hover { color: rgba(255,255,255,.85); background: rgba(255,255,255,.06); }
    #tab-transcriber-root.tsc-resizing,
    #tab-transcriber-root.tsc-resizing * { cursor: nwse-resize !important; user-select: none; }
  `
  document.head.appendChild(style)

  // ══════════════════════════════════════════════════════════════════
  // UI
  // ══════════════════════════════════════════════════════════════════

  const root = document.createElement('div')
  root.id = 'tab-transcriber-root'
  root.innerHTML = `
    <div id="tsc-card">
      <div id="tsc-drag" title="Drag to move">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">
          <circle cx="4" cy="3" r="1"/><circle cx="10" cy="3" r="1"/>
          <circle cx="4" cy="7" r="1"/><circle cx="10" cy="7" r="1"/>
          <circle cx="4" cy="11" r="1"/><circle cx="10" cy="11" r="1"/>
        </svg>
      </div>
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
          <button id="tsc-sync" class="tsc-sync-on" title="Sync: delay video to match subtitles">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2 7a5 5 0 019.5-1.5M12 7a5 5 0 01-9.5 1.5"/>
              <path d="M11.5 1.5v4h-4M2.5 12.5v-4h4"/>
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
    <div id="tsc-resize" title="Drag to resize" aria-label="Resize">
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
        <line x1="2" y1="10" x2="10" y2="2"/>
        <line x1="5" y1="10" x2="10" y2="5"/>
      </svg>
    </div>
  `
  document.body.appendChild(root)

  const card = root.querySelector('#tsc-card')
  const recogText = root.querySelector('#tsc-recog .tsc-text')
  const transText = root.querySelector('#tsc-trans .tsc-text')
  const startBtn = root.querySelector('#tsc-start')
  const stopBtn = root.querySelector('#tsc-stop')
  const clearBtn = root.querySelector('#tsc-clear')
  const closeBtn = root.querySelector('#tsc-close')
  const syncBtn = root.querySelector('#tsc-sync')
  const dot = root.querySelector('#tsc-dot')
  const statusText = root.querySelector('#tsc-status-text')
  const sourceLangEl = root.querySelector('#tsc-source-lang')
  const targetLangEl = root.querySelector('#tsc-target-lang')

  function setLive(live) {
    dot.classList.toggle('live', live)
    dot.classList.toggle('buffering', false)
    statusText.textContent = live ? 'Listening' : 'Ready'
  }

  function setBuffering() {
    dot.classList.remove('live')
    dot.classList.add('buffering')
    statusText.textContent = 'Syncing...'
  }

  // ══════════════════════════════════════════════════════════════════
  // STATE
  // ══════════════════════════════════════════════════════════════════

  let syncMode = true
  let syncPlayer = null
  let capturing = false
  let lastSourceLang = null
  let lockedSourceLang = null

  // ══════════════════════════════════════════════════════════════════
  // DRAG TO REPOSITION
  // ══════════════════════════════════════════════════════════════════

  // Restore last position (if user has dragged the card before)
  try {
    const saved = JSON.parse(localStorage.getItem('tsc-position') || 'null')
    if (saved && Number.isFinite(saved.top) && Number.isFinite(saved.left)) {
      root.style.bottom = 'auto'
      root.style.transform = 'none'
      root.style.left = saved.left + 'px'
      root.style.top = saved.top + 'px'
    }
  } catch (e) {}

  // Restore last size (if user has resized the card before)
  try {
    const savedSize = JSON.parse(localStorage.getItem('tsc-size') || 'null')
    if (
      savedSize &&
      Number.isFinite(savedSize.width) &&
      Number.isFinite(savedSize.height) &&
      savedSize.width >= 320 &&
      savedSize.height >= 200 &&
      savedSize.width <= window.innerWidth * 0.95 &&
      savedSize.height <= window.innerHeight * 0.95
    ) {
      root.style.width = savedSize.width + 'px'
      root.style.height = savedSize.height + 'px'
      card.style.width = '100%'
      card.style.height = '100%'
    }
  } catch (e) {}

  const dragBar = root.querySelector('#tsc-drag')
  let isDragging = false
  let dragOffsetX = 0
  let dragOffsetY = 0

  dragBar.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return
    isDragging = true
    const rect = root.getBoundingClientRect()
    dragOffsetX = e.clientX - rect.left
    dragOffsetY = e.clientY - rect.top
    // Switch from the default centered-bottom layout to explicit positioning
    root.style.bottom = 'auto'
    root.style.transform = 'none'
    root.style.left = rect.left + 'px'
    root.style.top = rect.top + 'px'
    root.classList.add('tsc-dragging')
    e.preventDefault()
  })

  document.addEventListener('mousemove', (e) => {
    if (!isDragging) return
    const w = root.offsetWidth
    const h = root.offsetHeight
    const maxLeft = Math.max(0, window.innerWidth - w)
    const maxTop = Math.max(0, window.innerHeight - h)
    const newLeft = Math.max(0, Math.min(maxLeft, e.clientX - dragOffsetX))
    const newTop = Math.max(0, Math.min(maxTop, e.clientY - dragOffsetY))
    root.style.left = newLeft + 'px'
    root.style.top = newTop + 'px'
  })

  document.addEventListener('mouseup', () => {
    if (!isDragging) return
    isDragging = false
    root.classList.remove('tsc-dragging')
    try {
      const rect = root.getBoundingClientRect()
      localStorage.setItem('tsc-position', JSON.stringify({ top: rect.top, left: rect.left }))
    } catch (e) {}
  })

  // ══════════════════════════════════════════════════════════════════
  // RESIZE (top-left corner)
  // ══════════════════════════════════════════════════════════════════

  const RESIZE_MIN_W = 320
  const RESIZE_MIN_H = 200
  const resizeHandle = root.querySelector('#tsc-resize')
  let isResizing = false
  let resizeOrigin = null

  // Top-left follows the mouse, bottom-right stays fixed.
  // When clamped, the left/top shift so the bottom-right doesn't move.
  function clampResize(start, newWidth, newHeight) {
    const maxW = Math.max(RESIZE_MIN_W, Math.floor(window.innerWidth * 0.9))
    const maxH = Math.max(RESIZE_MIN_H, Math.floor(window.innerHeight * 0.9))
    const w = Math.max(RESIZE_MIN_W, Math.min(maxW, newWidth))
    const h = Math.max(RESIZE_MIN_H, Math.min(maxH, newHeight))
    return {
      left: start.left + start.width - w,
      top: start.top + start.height - h,
      width: w,
      height: h,
    }
  }

  resizeHandle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    isResizing = true
    const rect = root.getBoundingClientRect()
    resizeOrigin = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    }
    root.classList.add('tsc-resizing')
  })

  document.addEventListener('mousemove', (e) => {
    if (!isResizing) return
    const dx = e.clientX - resizeOrigin.mouseX
    const dy = e.clientY - resizeOrigin.mouseY
    const { left, top, width, height } = clampResize(
      resizeOrigin,
      resizeOrigin.width - dx,
      resizeOrigin.height - dy
    )
    root.style.left = left + 'px'
    root.style.top = top + 'px'
    root.style.width = width + 'px'
    root.style.height = height + 'px'
    card.style.width = '100%'
    card.style.height = '100%'
  })

  document.addEventListener('mouseup', () => {
    if (!isResizing) return
    isResizing = false
    root.classList.remove('tsc-resizing')
    try {
      const rect = root.getBoundingClientRect()
      localStorage.setItem('tsc-size', JSON.stringify({ width: rect.width, height: rect.height }))
      // Resize also moves the top-left, so persist the new position too
      localStorage.setItem('tsc-position', JSON.stringify({ top: rect.top, left: rect.left }))
    } catch (e) {}
  })

  // ══════════════════════════════════════════════════════════════════
  // EVENT HANDLERS
  // ══════════════════════════════════════════════════════════════════

  syncBtn.onclick = () => {
    if (capturing) return
    syncMode = !syncMode
    syncBtn.classList.toggle('tsc-sync-off', !syncMode)
    syncBtn.classList.toggle('tsc-sync-on', syncMode)
  }

  startBtn.onclick = () => {
    startBtn.disabled = true
    if (syncMode) startSync()
    else startClassic()
  }

  function startClassic() {
    chrome.runtime.sendMessage({ action: 'startCapture' }, (resp) => {
      if (resp?.success) {
        capturing = true
        stopBtn.disabled = false
        setLive(true)
      } else {
        startBtn.disabled = false
        alert('Failed to start: ' + (resp?.error || 'Unknown error'))
      }
    })
  }

  function startSync() {
    const video = document.querySelector('video')
    if (!video) {
      startBtn.disabled = false
      alert('No video element found on this page.')
      return
    }

    syncPlayer = new SyncPlayer(video)
    window.__tscSyncPlayer = syncPlayer

    chrome.runtime.sendMessage({ action: 'startSyncCapture' }, (resp) => {
      if (resp?.success) {
        capturing = true
        stopBtn.disabled = false
        setBuffering()
        syncPlayer.start()
      } else {
        startBtn.disabled = false
        alert('Failed to start sync mode.')
      }
    })
  }

  stopBtn.onclick = () => {
    if (syncPlayer) { syncPlayer.stop(); syncPlayer = null }
    chrome.runtime.sendMessage({ action: 'stopCapture' }, () => {
      startBtn.disabled = false
      stopBtn.disabled = true
      capturing = false
      setLive(false)
    })
  }

  clearBtn.onclick = () => {
    recogText.textContent = 'Click Start to begin transcription…'
    recogText.classList.add('tsc-placeholder')
    transText.textContent = 'Translation will appear here'
    transText.classList.add('tsc-placeholder')
    lockedSourceLang = null
    renderSourceLangBadge()
    chrome.runtime.sendMessage({ action: 'clearTranscript' })
  }

  closeBtn.onclick = () => {
    if (syncPlayer) { syncPlayer.stop(); syncPlayer = null }
    capturing = false
    root.style.animation = 'tsc-exit 0.25s cubic-bezier(0.16, 1, 0.3, 1) forwards'
    chrome.runtime.sendMessage({ action: 'closeTranscriber' })
    setTimeout(() => { root.remove(); style.remove() }, 250)
  }

  // ══════════════════════════════════════════════════════════════════
  // MESSAGE HANDLER
  // ══════════════════════════════════════════════════════════════════

  // ══════════════════════════════════════════════════════════════════
  // SOURCE LANGUAGE LOCK (click the badge to pin the guess)
  // ══════════════════════════════════════════════════════════════════

  function renderSourceLangBadge() {
    const code = (lockedSourceLang || lastSourceLang || '').toUpperCase()
    if (lockedSourceLang) {
      sourceLangEl.classList.add('tsc-lang-locked')
      if (!sourceLangEl.querySelector('.tsc-lock-icon')) {
        const ns = 'http://www.w3.org/2000/svg'
        const svg = document.createElementNS(ns, 'svg')
        svg.setAttribute('class', 'tsc-lock-icon')
        svg.setAttribute('viewBox', '0 0 12 12')
        svg.setAttribute('fill', 'none')
        svg.setAttribute('stroke', 'currentColor')
        svg.setAttribute('stroke-width', '1.6')
        svg.setAttribute('stroke-linecap', 'round')
        svg.setAttribute('stroke-linejoin', 'round')
        svg.innerHTML = `
          <rect x="3" y="6" width="6" height="4.5" rx="1" fill="currentColor" opacity=".85" stroke="none"/>
          <path d="M4.5 6V4.3a1.5 1.5 0 013 0V6"/>
        `
        sourceLangEl.insertBefore(svg, sourceLangEl.firstChild)
      }
      sourceLangEl.title = `Locked to ${lockedSourceLang.toUpperCase()} — click to unlock`
    } else {
      sourceLangEl.classList.remove('tsc-lang-locked')
      const icon = sourceLangEl.querySelector('.tsc-lock-icon')
      if (icon) icon.remove()
      sourceLangEl.title = lastSourceLang ? 'Click to lock the detected language' : ''
    }
    // Update the trailing text node without disturbing the icon
    const last = sourceLangEl.lastChild
    if (last && last.nodeType === Node.TEXT_NODE) {
      last.nodeValue = code || '··'
    } else {
      sourceLangEl.appendChild(document.createTextNode(code || '··'))
    }
  }

  sourceLangEl.addEventListener('click', (e) => {
    e.stopPropagation()
    if (lockedSourceLang) {
      lockedSourceLang = null
      chrome.runtime.sendMessage({ action: 'setLangLock', locked: false })
    } else if (lastSourceLang) {
      lockedSourceLang = lastSourceLang
      chrome.runtime.sendMessage({
        action: 'setLangLock',
        locked: true,
        lang: lastSourceLang,
      })
    }
    renderSourceLangBadge()
  })

  // ══════════════════════════════════════════════════════════════════
  // MESSAGE HANDLER
  // ══════════════════════════════════════════════════════════════════

  chrome.runtime.onMessage.addListener((request) => {
    switch (request.action) {
      case 'updateFrench':
        recogText.classList.remove('tsc-placeholder')
        recogText.textContent = request.text
        recogText.scrollTop = recogText.scrollHeight
        if (request.langCode && request.langCode !== lastSourceLang) {
          lastSourceLang = request.langCode
          renderSourceLangBadge()
          if (!lockedSourceLang) {
            sourceLangEl.classList.remove('tsc-lang-pop')
            void sourceLangEl.offsetWidth
            sourceLangEl.classList.add('tsc-lang-pop')
          }
        }
        if (dot.classList.contains('buffering')) setLive(true)
        break
      case 'updateEnglish':
        transText.classList.remove('tsc-placeholder')
        transText.textContent = request.text
        transText.scrollTop = transText.scrollHeight
        if (request.targetLangCode) targetLangEl.textContent = request.targetLangCode.toUpperCase()
        break
      case 'closeTranscriber':
        if (syncPlayer) { syncPlayer.stop(); syncPlayer = null }
        root.remove(); style.remove()
        break
      case 'captureError':
        startBtn.disabled = false
        stopBtn.disabled = true
        capturing = false
        setLive(false)
        if (syncPlayer) { syncPlayer.stop(); syncPlayer = null }
        break
    }
  })

  // ══════════════════════════════════════════════════════════════════
  // VAD + SLIDING WINDOW (audio chunking tuned to natural speech)
  // ══════════════════════════════════════════════════════════════════

  const TIMESLICE_MS = 500
  const MIN_BUFFER_MS = 2500 // wait for at least 2.5s of new audio before flushing
  const MAX_BUFFER_MS = 7000 // hard cap — force flush if buffer grows this long
  const MAX_INTERVAL_MS = 5500 // force flush at least this often even mid-speech
  const OVERLAP_CHUNKS = 3 // keep last 1.5s as overlap into the next chunk
  const SILENCE_THRESHOLD = 0.012 // RMS below this counts as silence
  const MIN_SILENCE_MS = 550 // silence must last this long to trigger a flush

  // ══════════════════════════════════════════════════════════════════
  // SYNCPLAYER
  // ══════════════════════════════════════════════════════════════════

  class SyncPlayer {
    constructor(videoEl) {
      this.sourceVideo = videoEl
      this.audioStream = null
      this.videoStream = null
      this.audioRecorder = null
      this.videoRecorder = null
      this.segments = []
      this.overlay = null
      this.delayMs = 6000
      this.segmentMs = 5000
      this.isPlaying = false
      this.playbackIdx = -1
      this.rafId = null
      this.active = false
      this._loading = false
      this._loadStart = 0
      // VAD + sliding window audio state
      this._audioCtx = null
      this._analyser = null
      this._rmsBuf = null
      this._chunkBuffer = []
      this._lastSpeechAt = 0
      this._lastFlushAt = 0
      this._flushTimer = null
    }

    start() {
      this.active = true
      try {
        // Separate streams so video recorder restarts don't disrupt audio
        this.audioStream = this.sourceVideo.captureStream()
        this.videoStream = this.sourceVideo.captureStream()
      } catch (e) {
        console.error('[SyncPlayer] captureStream failed:', e)
        return
      }
      this.startAudioCapture()
      this.startVideoSegment()
      this.createOverlay()
      this.positionOverlay()
      this.playbackLoop()
    }

    stop() {
      this.active = false
      if (this._flushTimer) { clearInterval(this._flushTimer); this._flushTimer = null }
      if (this.audioRecorder?.state !== 'inactive') this.audioRecorder.stop()
      if (this.videoRecorder?.state !== 'inactive') this.videoRecorder.stop()
      this.audioStream?.getTracks().forEach((t) => t.stop())
      this.videoStream?.getTracks().forEach((t) => t.stop())
      if (this._audioCtx) { try { this._audioCtx.close() } catch (e) {} this._audioCtx = null }
      this._analyser = null
      this._rmsBuf = null
      this._chunkBuffer = []
      if (this.rafId) cancelAnimationFrame(this.rafId)
      if (this.overlay) { this.overlay.pause(); this.overlay.remove() }
      if (this.sourceVideo) {
        this.sourceVideo.muted = false
        this.sourceVideo.style.opacity = ''
      }
      this.segments.forEach((s) => URL.revokeObjectURL(s.url))
      this.segments = []
      if (window.__tscSyncPlayer === this) window.__tscSyncPlayer = null
    }

    // ── Audio → transcription (VAD + sliding window) ──

    _getRMS() {
      if (!this._analyser || !this._rmsBuf) return 1
      this._analyser.getByteTimeDomainData(this._rmsBuf)
      let sum = 0
      for (let i = 0; i < this._rmsBuf.length; i++) {
        const v = (this._rmsBuf[i] - 128) / 128
        sum += v * v
      }
      return Math.sqrt(sum / this._rmsBuf.length)
    }

    _evaluateAudioFlush() {
      if (!this.active || this._chunkBuffer.length === 0) return
      const bufferMs = this._chunkBuffer.length * TIMESLICE_MS
      if (bufferMs < MIN_BUFFER_MS) return

      const now = performance.now()
      const rms = this._getRMS()
      const silentFor = rms < SILENCE_THRESHOLD ? now - this._lastSpeechAt : 0

      const endOfSpeech = silentFor >= MIN_SILENCE_MS
      const bufferTooLong = bufferMs >= MAX_BUFFER_MS
      const intervalExceeded = now - this._lastFlushAt >= MAX_INTERVAL_MS

      if (endOfSpeech || bufferTooLong || intervalExceeded) {
        this._flushAudioBuffer()
      }
    }

    _flushAudioBuffer() {
      // Need strictly more than the overlap so the next chunk has audio to
      // inherit; otherwise keep accumulating.
      if (this._chunkBuffer.length <= OVERLAP_CHUNKS) return

      const toProcess = this._chunkBuffer.slice(0, this._chunkBuffer.length - OVERLAP_CHUNKS)
      const toRetain = this._chunkBuffer.slice(this._chunkBuffer.length - OVERLAP_CHUNKS)

      this._chunkBuffer = toRetain
      this._lastFlushAt = performance.now()

      const blob = new Blob(toProcess, { type: 'audio/webm' })
      if (blob.size < 2000) return

      blob.arrayBuffer().then((buf) => {
        if (!this.active) return
        try {
          chrome.runtime.sendMessage({
            action: 'processAudioChunk',
            audioData: Array.from(new Uint8Array(buf)),
          })
        } catch (e) {}
      })
    }

    startAudioCapture() {
      const audioOnly = new MediaStream(this.audioStream.getAudioTracks())

      // VAD tap on the same audio source
      try {
        this._audioCtx = new AudioContext()
        const src = this._audioCtx.createMediaStreamSource(audioOnly)
        this._analyser = this._audioCtx.createAnalyser()
        this._analyser.fftSize = 512
        this._analyser.smoothingTimeConstant = 0.4
        src.connect(this._analyser)
        this._rmsBuf = new Uint8Array(this._analyser.fftSize)
      } catch (e) {
        console.warn('[SyncPlayer] VAD setup failed, falling back to time-based flush:', e)
      }

      this._chunkBuffer = []
      this._lastSpeechAt = performance.now()
      this._lastFlushAt = 0

      this.audioRecorder = new MediaRecorder(audioOnly, {
        mimeType: 'audio/webm;codecs=opus',
      })

      this.audioRecorder.ondataavailable = (e) => {
        if (!this.active || e.data.size === 0) return
        this._chunkBuffer.push(e.data)

        const rms = this._getRMS()
        if (rms >= SILENCE_THRESHOLD) this._lastSpeechAt = performance.now()

        this._evaluateAudioFlush()
      }

      this.audioRecorder.start(TIMESLICE_MS)

      // Safety net for long silence stretches where MediaRecorder may not
      // emit a chunk and we still need to enforce MAX_INTERVAL_MS.
      this._flushTimer = setInterval(() => this._evaluateAudioFlush(), 400)
    }

    // ── Video segments → delayed playback ──

    startVideoSegment() {
      if (!this.active || !this.videoStream?.active) return

      const startTime = performance.now()
      let chunks = []
      const recorder = new MediaRecorder(this.videoStream, {
        mimeType: 'video/webm;codecs=vp8,opus',
        videoBitsPerSecond: 2500000,
      })

      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data) }

      recorder.onstop = () => {
        if (chunks.length > 0 && this.active) {
          const blob = new Blob(chunks, { type: 'video/webm' })
          if (blob.size > 1000) {
            this.segments.push({ blob, url: URL.createObjectURL(blob), timestamp: startTime })
          }
        }
        chunks = []
        if (this.active && this.videoStream?.active) {
          setTimeout(() => this.startVideoSegment(), 50)
        }
      }

      recorder.start()
      this.videoRecorder = recorder
      setTimeout(() => { if (recorder.state === 'recording') recorder.stop() }, this.segmentMs)
    }

    createOverlay() {
      const v = document.createElement('video')
      v.setAttribute('playsinline', '')
      v.setAttribute('preload', 'auto')
      v.muted = true
      v.style.cssText = 'position:fixed; z-index:2147483646; background:#000; pointer-events:none; opacity:0;'
      document.body.appendChild(v)
      this.overlay = v
    }

    positionOverlay() {
      if (!this.sourceVideo || !this.overlay) return
      const r = this.sourceVideo.getBoundingClientRect()
      this.overlay.style.left = r.left + 'px'
      this.overlay.style.top = r.top + 'px'
      this.overlay.style.width = r.width + 'px'
      this.overlay.style.height = r.height + 'px'
    }

    loadSegment(idx) {
      const seg = this.segments[idx]
      if (!seg) return
      this._loading = true
      this._loadStart = performance.now()
      this.playbackIdx = idx
      // Fully reset video element before loading new blob
      this.overlay.pause()
      this.overlay.removeAttribute('src')
      this.overlay.load()
      this.overlay.src = seg.url
      this.overlay.muted = true
      this.overlay.load()
    }

    playbackLoop() {
      if (!this.active) return
      this.positionOverlay()
      const now = performance.now()
      const ov = this.overlay

      // Waiting for segment to load
      if (this._loading) {
        if (ov.readyState >= 3) {
          ov.play().then(() => {
            ov.style.opacity = '1'
            this.sourceVideo.style.opacity = '0'
            this.sourceVideo.muted = true
            ov.muted = false
            this.isPlaying = true
            this._loading = false
          }).catch((e) => {
            console.error('[SyncPlayer] play() failed:', e.name, e.message)
            this._loading = false
          })
        } else if (now - this._loadStart > 3000) {
          console.warn('[SyncPlayer] Segment timeout, skipping')
          const next = this.segments.findIndex((s, i) => i > this.playbackIdx && now - s.timestamp >= this.delayMs)
          this._loading = false
          if (next >= 0) this.loadSegment(next)
        }
        this.rafId = requestAnimationFrame(() => this.playbackLoop())
        return
      }

      // Find first segment old enough
      if (!this.isPlaying && this.segments.length > 0) {
        const idx = this.segments.findIndex((s) => now - s.timestamp >= this.delayMs)
        if (idx >= 0) this.loadSegment(idx)
      }

      // Segment ended → play next
      if (this.isPlaying && ov.ended) {
        const next = this.segments.findIndex((s, i) => i > this.playbackIdx && now - s.timestamp >= this.delayMs)
        if (next >= 0) {
          this.loadSegment(next)
        } else {
          ov.style.opacity = '0.3'
        }
      }

      // Keep overlay healthy
      if (this.isPlaying && !ov.ended && ov.readyState >= 3) {
        ov.style.opacity = '1'
        this.sourceVideo.style.opacity = '0'
      }

      // Cleanup
      while (this.segments.length > 0 && this.playbackIdx > 3) {
        URL.revokeObjectURL(this.segments[0].url)
        this.segments.shift()
        this.playbackIdx--
      }
      while (this.segments.length > 30) {
        const old = this.segments.shift()
        URL.revokeObjectURL(old.url)
        if (this.playbackIdx > 0) this.playbackIdx--
      }

      this.rafId = requestAnimationFrame(() => this.playbackLoop())
    }
  }

  console.log('[Content] Transcriber UI ready (sync mode)')
})()
