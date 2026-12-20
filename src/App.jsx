import { useEffect, useRef, useState } from 'react'
import { projectInfo } from './projectInfo'
import './App.css'

// IMPORTANT: VITE_* environment variables are embedded in the public browser bundle.
// Never put API keys or secrets in VITE_API_BASE_URL or any other VITE_* variable.
const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '')
const PROVIDER_WAKE_NOTICE_MS = 3_500
const PROVIDER_FETCH_TIMEOUT_MS = 75_000

function apiUrl(pathname) {
  return `${API_BASE}${pathname}`
}

const STORAGE_KEY = 'sparrow-chats'
const PROVIDER_STORAGE_KEY = 'sparrow-provider'
const PLACEHOLDER_TITLE = 'New conversation'
const MAX_BACKFILL_PER_LOAD = 5
const EMPTY_MESSAGES = []
const SLOW_REPLY_DELAY_MS = 10_000
const SUGGESTIONS = [
  { icon: '✳', title: 'Get inspired', prompt: 'Give me 5 creative ideas for my next personal project.' },
  { icon: '⌘', title: 'Write some code', prompt: 'Show me a simple JavaScript function to debounce a search input.' },
  { icon: '↗', title: 'Plan a trip', prompt: 'Help me plan a relaxed 3-day weekend trip. Ask me where I want to go.' },
  { icon: '☼', title: 'Learn something', prompt: 'Explain how the internet works in a simple, friendly way.' },
]

function readChats() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    return Array.isArray(stored) ? stored : []
  } catch {
    return []
  }
}

function readStoredProvider() {
  try {
    const stored = localStorage.getItem(PROVIDER_STORAGE_KEY)
    return stored === 'magnitude' || stored === 'gemini' ? stored : ''
  } catch {
    return ''
  }
}

async function parseJsonResponse(response) {
  const raw = await response.text()
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function getStatusTone(providerKey, provider) {
  if (!provider) return 'pending'
  if (providerKey === 'magnitude') {
    if (provider.status === 'ready') return 'ready'
    if (provider.status === 'no-model') return 'warning'
    return 'offline'
  }
  return provider.configured ? 'ready' : 'warning'
}

function getProviderLabel(providerKey) {
  return providerKey === 'magnitude' ? 'Local Magnitude' : 'Google Gemini'
}

function getProviderSummary(providerKey, provider) {
  if (!provider) return 'Checking...'
  if (providerKey === 'magnitude') {
    if (provider.status === 'ready') return provider.model || 'Ready'
    if (provider.modelMismatch) return 'Model ID mismatch'
    if (provider.status === 'no-model') return 'No model ready'
    return 'Offline'
  }
  if (!provider.configured) return 'API key missing'
  return provider.model || 'gemini-3.5-flash-lite'
}

function getProviderBadgeText(providerKey, provider) {
  if (!provider) return 'Checking'
  if (providerKey === 'magnitude') {
    if (provider.status === 'ready') return 'Ready'
    if (provider.modelMismatch) return 'Mismatch'
    if (provider.status === 'no-model') return 'No model'
    return 'Offline'
  }
  return provider.configured ? 'Configured' : 'No key'
}

function countCompletedTurns(messages) {
  if (!Array.isArray(messages)) return 0
  let users = 0
  let assistants = 0
  for (const message of messages) {
    if (message?.role === 'user') users += 1
    else if (message?.role === 'assistant') assistants += 1
  }
  return Math.min(users, assistants)
}

function isLegacyRawTitle(chat) {
  if (!chat || chat.titleSource || !Array.isArray(chat.messages)) return false
  if (countCompletedTurns(chat.messages) < 1) return false
  const currentTitle = typeof chat.title === 'string' ? chat.title.trim() : ''
  if (!currentTitle || currentTitle === PLACEHOLDER_TITLE) return true
  const firstUser = chat.messages.find((message) => message?.role === 'user' && typeof message.text === 'string')?.text.trim()
  if (!firstUser) return false
  const expectedOld = firstUser.length > 42 ? `${firstUser.slice(0, 42).trimEnd()}…` : firstUser
  const normalizedTitle = currentTitle.toLowerCase()
  return (
    normalizedTitle === firstUser.toLowerCase()
    || normalizedTitle === expectedOld.toLowerCase()
  )
}

function needsBackfillTitle(chat) {
  if (!chat || !Array.isArray(chat.messages) || countCompletedTurns(chat.messages) < 1) return false
  const currentTitle = typeof chat.title === 'string' ? chat.title.trim() : ''
  if (!currentTitle || currentTitle === PLACEHOLDER_TITLE) return true
  if (chat.titleSource === 'placeholder') return true
  return isLegacyRawTitle(chat)
}

function shouldGenerateTitle(chat, messagesOverride = null) {
  const msgs = messagesOverride ?? chat?.messages
  const turns = countCompletedTurns(msgs)
  if (turns < 1) return false
  if (needsBackfillTitle({ ...chat, messages: msgs })) return true
  if (chat.titleSource === 'auto') {
    const lastTurnCount = typeof chat.titleTurnCount === 'number' ? chat.titleTurnCount : 0
    return turns <= 3 && turns > lastTurnCount
  }
  return false
}

function ensureUniqueTitle(candidateTitle, chatId, allChats) {
  const base = candidateTitle.replace(/\s+/g, ' ').trim() || PLACEHOLDER_TITLE
  const taken = new Set(
    allChats
      .filter((chat) => chat.id !== chatId && typeof chat.title === 'string')
      .map((chat) => chat.title.replace(/\s+/g, ' ').trim().toLowerCase()),
  )
  if (!taken.has(base.toLowerCase())) return base
  let suffix = 2
  while (taken.has(`${base} (${suffix})`.toLowerCase())) {
    suffix += 1
  }
  return `${base} (${suffix})`
}

function pickReadyProvider(activeProvider, providerInfo) {
  const providers = providerInfo?.providers
  if (!providers) return ''
  const isReady = (key) => (key === 'magnitude' ? providers.magnitude?.status === 'ready' : Boolean(providers.gemini?.configured))
  if (isReady(activeProvider)) return activeProvider
  if (isReady(providerInfo.defaultProvider)) return providerInfo.defaultProvider
  if (isReady('magnitude')) return 'magnitude'
  if (isReady('gemini')) return 'gemini'
  return ''
}

function Icon({ name, size = 20 }) {
  const paths = {
    spark: <><path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3Z" /><path d="m19 14 .9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9L19 14Z" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    chat: <><path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z" /></>,
    arrow: <><path d="M7 17 17 7M7 7h10v10" /></>,
    send: <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></>,
    menu: <><path d="M4 6h16M4 12h16M4 18h16" /></>,
    close: <><path d="m18 6-12 12M6 6l12 12" /></>,
    down: <><path d="m7 10 5 5 5-5" /></>,
    check: <><path d="m5 12 4.5 4.5L19 7" /></>,
    refresh: <><path d="M20 11a8 8 0 1 0 2.3 5.7M20 4v7h-7" /></>,
    download: <><path d="M12 3v12M7 10l5 5 5-5M5 20h14" /></>,
    trash: <><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" /></>,
    info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
    file: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" /><path d="M14 3v5h5" /></>,
    folder: <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /></>,
    github: <><path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12.3 12.3 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" /></>,
  }

  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  )
}

function App() {
  const [chats, setChats] = useState(readChats)
  const [activeId, setActiveId] = useState(null)
  const [draft, setDraft] = useState('')
  const [pendingId, setPendingId] = useState(null)
  const [pendingProvider, setPendingProvider] = useState(null)
  const [slowReply, setSlowReply] = useState(false)
  const [error, setError] = useState('')
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [providerInfo, setProviderInfo] = useState(null)
  const [selectedProvider, setSelectedProvider] = useState(readStoredProvider)
  const [providerError, setProviderError] = useState('')
  const [checkingProviders, setCheckingProviders] = useState(false)
  const [wakingServer, setWakingServer] = useState(false)
  const [providerMenuOpen, setProviderMenuOpen] = useState(false)
  const [spaceMenuOpen, setSpaceMenuOpen] = useState(false)
  const [confirmClearChats, setConfirmClearChats] = useState(false)
  const [projectModalOpen, setProjectModalOpen] = useState(false)

  const textareaRef = useRef(null)
  const bottomRef = useRef(null)
  const pickerRef = useRef(null)
  const spaceMenuRef = useRef(null)
  const chatsRef = useRef(chats)
  const titlingIdsRef = useRef(new Set())
  const backfillAttemptedRef = useRef(new Set())
  const activeChat = chats.find((chat) => chat.id === activeId)
  const messages = activeChat?.messages ?? EMPTY_MESSAGES
  const isPending = pendingId === activeId && activeId !== null

  const activeProvider = selectedProvider || providerInfo?.defaultProvider || 'magnitude'
  const activeProviderStatus = providerInfo?.providers?.[activeProvider] ?? null
  const activeTone = getStatusTone(activeProvider, activeProviderStatus)
  const wakingNotice = wakingServer ? 'Waking up server (can take ~1 min on free hosting)…' : ''
  const statusNotice = providerError || wakingNotice || activeProviderStatus?.message || ''

  useEffect(() => {
    chatsRef.current = chats
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(chats))
    } catch {
      // Ignore storage quota / privacy errors in the browser.
    }
  }, [chats])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, isPending, error, slowReply])

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    const wakeTimer = setTimeout(() => {
      if (!cancelled) setWakingServer(true)
    }, PROVIDER_WAKE_NOTICE_MS)
    const timeoutTimer = setTimeout(() => controller.abort(), PROVIDER_FETCH_TIMEOUT_MS)

    async function load() {
      setCheckingProviders(true)
      try {
        const response = await fetch(apiUrl('/api/providers'), { signal: controller.signal })
        const data = await parseJsonResponse(response)
        if (!response.ok || !data?.providers) {
          throw new Error(data?.error || 'Could not check available AI providers.')
        }
        if (!cancelled) {
          setProviderInfo(data)
          setProviderError('')
        }
      } catch (err) {
        if (!cancelled) {
          if (err instanceof Error && err.name === 'AbortError') {
            setProviderError('The server took too long to wake up. Wait a moment and click Retry.')
          } else {
            setProviderError(err instanceof Error ? err.message : 'Could not reach the Sparrow API server.')
          }
        }
      } finally {
        clearTimeout(wakeTimer)
        clearTimeout(timeoutTimer)
        if (!cancelled) {
          setWakingServer(false)
          setCheckingProviders(false)
        }
      }
    }
    load()
    return () => {
      cancelled = true
      clearTimeout(wakeTimer)
      clearTimeout(timeoutTimer)
      controller.abort()
    }
  }, [])

  useEffect(() => {
    if (!providerMenuOpen) return undefined
    function handlePointerDown(event) {
      if (pickerRef.current && !pickerRef.current.contains(event.target)) {
        setProviderMenuOpen(false)
      }
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') setProviderMenuOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [providerMenuOpen])

  useEffect(() => {
    if (!spaceMenuOpen) return undefined
    function handlePointerDown(event) {
      if (spaceMenuRef.current && !spaceMenuRef.current.contains(event.target)) {
        setSpaceMenuOpen(false)
        setConfirmClearChats(false)
      }
    }
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setSpaceMenuOpen(false)
        setConfirmClearChats(false)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [spaceMenuOpen])

  useEffect(() => {
    if (!projectModalOpen) return undefined
    function handleKeyDown(event) {
      if (event.key === 'Escape') setProjectModalOpen(false)
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [projectModalOpen])

  useEffect(() => {
    if (!pendingId || pendingProvider !== 'magnitude') return undefined
    const timer = setTimeout(() => setSlowReply(true), SLOW_REPLY_DELAY_MS)
    return () => clearTimeout(timer)
  }, [pendingId, pendingProvider])

  async function requestChatTitle(chatId, messagesSnapshot, providerOverride) {
    if (!chatId || !providerOverride || titlingIdsRef.current.has(chatId)) return false
    const payloadMessages = Array.isArray(messagesSnapshot)
      ? messagesSnapshot
          .filter((message) => (message?.role === 'user' || message?.role === 'assistant') && typeof message.text === 'string' && message.text.trim())
          .map(({ role, text }) => ({ role: role === 'assistant' ? 'model' : 'user', text: text.trim() }))
      : []
    if (payloadMessages.length === 0) return false

    const existingTitles = chatsRef.current
      .filter((chat) => chat.id !== chatId && typeof chat.title === 'string' && chat.title.trim() && chat.title !== PLACEHOLDER_TITLE)
      .map((chat) => chat.title.trim())
      .slice(0, 50)

    titlingIdsRef.current.add(chatId)
    try {
      const response = await fetch(apiUrl('/api/title'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: providerOverride,
          messages: payloadMessages,
          existingTitles,
        }),
      })
      const data = await parseJsonResponse(response)
      if (!response.ok || typeof data?.title !== 'string' || !data.title.trim()) {
        console.warn(
          `[Sparrow] Auto-title failed (HTTP ${response.status}) for chat ${chatId}:`,
          data?.error || 'empty title returned',
        )
        return false
      }

      const titledTurns = countCompletedTurns(messagesSnapshot)
      setChats((current) => current.map((chat) => {
        if (chat.id !== chatId) return chat
        const uniqueTitle = ensureUniqueTitle(data.title, chatId, current)
        return {
          ...chat,
          title: uniqueTitle,
          titleSource: 'auto',
          titleTurnCount: titledTurns,
        }
      }))
      return true
    } catch (err) {
      console.warn(
        `[Sparrow] Auto-title request error for chat ${chatId}:`,
        err instanceof Error ? err.message : String(err),
      )
      return false
    } finally {
      titlingIdsRef.current.delete(chatId)
    }
  }

  useEffect(() => {
    if (!providerInfo) return undefined
    const readyProvider = pickReadyProvider(activeProvider, providerInfo)
    if (!readyProvider) return undefined

    const queue = chatsRef.current
      .filter((chat) => needsBackfillTitle(chat) && !backfillAttemptedRef.current.has(`${chat.id}:${readyProvider}`))
      .slice(0, MAX_BACKFILL_PER_LOAD)

    if (queue.length === 0) return undefined

    let cancelled = false
    async function backfill() {
      for (const chat of queue) {
        if (cancelled) break
        if (titlingIdsRef.current.has(chat.id)) continue
        const attemptKey = `${chat.id}:${readyProvider}`
        backfillAttemptedRef.current.add(attemptKey)
        const ok = await requestChatTitle(chat.id, chat.messages, readyProvider)
        if (!ok && cancelled) {
          backfillAttemptedRef.current.delete(attemptKey)
        }
      }
    }
    backfill()
    return () => {
      cancelled = true
    }
  }, [providerInfo, activeProvider])

  async function refreshProviders() {
    setCheckingProviders(true)
    const controller = new AbortController()
    const wakeTimer = setTimeout(() => setWakingServer(true), PROVIDER_WAKE_NOTICE_MS)
    const timeoutTimer = setTimeout(() => controller.abort(), PROVIDER_FETCH_TIMEOUT_MS)
    try {
      const response = await fetch(apiUrl('/api/providers'), { signal: controller.signal })
      const data = await parseJsonResponse(response)
      if (!response.ok || !data?.providers) {
        throw new Error(data?.error || 'Could not check available AI providers.')
      }
      setProviderInfo(data)
      setProviderError('')
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setProviderError('The server took too long to wake up. Wait a moment and click Retry.')
      } else {
        setProviderError(err instanceof Error ? err.message : 'Could not reach the Sparrow API server.')
      }
    } finally {
      clearTimeout(wakeTimer)
      clearTimeout(timeoutTimer)
      setWakingServer(false)
      setCheckingProviders(false)
    }
  }

  function handleSelectProvider(providerKey) {
    setSelectedProvider(providerKey)
    setProviderMenuOpen(false)
    setError('')
    try {
      localStorage.setItem(PROVIDER_STORAGE_KEY, providerKey)
    } catch {
      // Ignore storage errors.
    }
    if (providerKey === 'magnitude') {
      refreshProviders()
    }
  }

  function closeSpaceMenu() {
    setSpaceMenuOpen(false)
    setConfirmClearChats(false)
  }

  function openProjectModal() {
    closeSpaceMenu()
    setSidebarOpen(false)
    setProjectModalOpen(true)
  }

  function exportChats() {
    if (chats.length === 0) return
    const dateStamp = new Date().toISOString().slice(0, 10)
    const blob = new Blob([JSON.stringify(chats, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `sparrow-chats-${dateStamp}.json`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
    closeSpaceMenu()
  }

  function clearAllChats() {
    setChats([])
    setActiveId(null)
    setDraft('')
    setError('')
    closeSpaceMenu()
    textareaRef.current?.focus()
  }

  function startNewChat() {
    setActiveId(null)
    setDraft('')
    setError('')
    setSidebarOpen(false)
    textareaRef.current?.focus()
  }

  async function sendMessage(text = draft) {
    const content = text.trim()
    if (!content || pendingId) return

    const chatId = activeId ?? crypto.randomUUID()
    const previousMessages = activeId ? (activeChat?.messages ?? []) : []
    const nextMessages = [...previousMessages, { role: 'user', text: content }]
    const isNewChat = previousMessages.length === 0
    const title = isNewChat ? PLACEHOLDER_TITLE : activeChat.title
    const updatedChat = isNewChat
      ? { id: chatId, title, titleSource: 'placeholder', titleTurnCount: 0, messages: nextMessages }
      : { ...activeChat, messages: nextMessages }

    setChats((current) => [updatedChat, ...current.filter((chat) => chat.id !== chatId)])
    setActiveId(chatId)
    setDraft('')
    setError('')
    setPendingId(chatId)
    setPendingProvider(activeProvider)
    setSlowReply(false)

    try {
      const response = await fetch(apiUrl('/api/chat'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: activeProvider,
          messages: nextMessages.map(({ role, text: messageText }) => ({
            role: role === 'assistant' ? 'model' : 'user',
            text: messageText,
          })),
        }),
      })
      const data = await parseJsonResponse(response)

      if (!response.ok) {
        throw new Error(data?.error || 'Could not get a reply. Please try again.')
      }
      if (!data?.reply) {
        throw new Error('Server returned an invalid response. Check that the Sparrow API is running.')
      }

      const assistantMessage = { role: 'assistant', text: data.reply, provider: data.provider, model: data.model }
      const completedMessages = [...nextMessages, assistantMessage]

      setChats((current) => current.map((chat) => chat.id === chatId
        ? { ...chat, messages: [...chat.messages, assistantMessage] }
        : chat))

      if (shouldGenerateTitle(updatedChat, completedMessages)) {
        void requestChatTitle(chatId, completedMessages, data.provider || activeProvider)
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Something went wrong. Please try again.')
    } finally {
      setPendingId(null)
      setPendingProvider(null)
      setSlowReply(false)
      textareaRef.current?.focus()
    }
  }

  function handleSubmit(event) {
    event.preventDefault()
    sendMessage()
  }

  function handleKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      sendMessage()
    }
  }

  function selectChat(id) {
    setActiveId(id)
    setDraft('')
    setError('')
    setSidebarOpen(false)
    const targetChat = chatsRef.current.find((chat) => chat.id === id)
    if (targetChat && needsBackfillTitle(targetChat)) {
      const readyProvider = pickReadyProvider(activeProvider, providerInfo)
      if (readyProvider) {
        void requestChatTitle(targetChat.id, targetChat.messages, readyProvider)
      }
    }
  }

  return (
    <main className="app-shell">
      {sidebarOpen && <button className="sidebar-backdrop" aria-label="Close menu" onClick={() => setSidebarOpen(false)} />}
      <aside className={`sidebar${sidebarOpen ? ' sidebar-open' : ''}`}>
        <div className="sidebar-top">
          <button
            type="button"
            className="brand"
            onClick={openProjectModal}
            aria-label="Open Sparrow project info"
          >
            <span className="brand-mark"><Icon name="spark" size={19} /></span>
            <span>sparrow<span className="brand-period">.</span></span>
          </button>
          <button className="icon-button sidebar-close" aria-label="Close menu" onClick={() => setSidebarOpen(false)}>
            <Icon name="close" />
          </button>
        </div>

        <button className="new-chat-button" onClick={startNewChat}>
          <Icon name="plus" size={18} />
          <span>New chat</span>
          <span className="new-chat-shortcut">⌘ K</span>
        </button>

        <div className="history-heading">YOUR CHATS</div>
        <nav className="chat-history" aria-label="Recent chats">
          {chats.length === 0 ? (
            <p className="empty-history">Your conversations will show up here.</p>
          ) : chats.map((chat) => (
            <button
              className={`history-item${chat.id === activeId ? ' history-item-active' : ''}`}
              key={chat.id}
              onClick={() => selectChat(chat.id)}
              title={chat.title}
            >
              <Icon name="chat" size={16} />
              <span>{chat.title}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-footer-wrap" ref={spaceMenuRef}>
          {spaceMenuOpen && (
            <div className="space-menu" role="menu" aria-label="Personal space">
              <div className="space-menu-summary">
                <strong>Saved in this browser</strong>
                <small>
                  {getProviderLabel(activeProvider)}
                  {' · '}
                  {getProviderSummary(activeProvider, activeProviderStatus)}
                </small>
              </div>

              <div className="space-menu-section">
                <div className="space-menu-label">Provider</div>
                {['magnitude', 'gemini'].map((providerKey) => {
                  const status = providerInfo?.providers?.[providerKey] ?? null
                  const tone = getStatusTone(providerKey, status)
                  const isSelected = activeProvider === providerKey
                  return (
                    <button
                      key={providerKey}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      className={`space-menu-item${isSelected ? ' space-menu-item-active' : ''}`}
                      onClick={() => handleSelectProvider(providerKey)}
                    >
                      <span className={`model-dot model-dot-${tone}`} />
                      <span>{getProviderLabel(providerKey)}</span>
                      {isSelected && <Icon name="check" size={14} />}
                    </button>
                  )
                })}
                <button
                  type="button"
                  role="menuitem"
                  className="space-menu-item"
                  onClick={refreshProviders}
                  disabled={checkingProviders}
                >
                  <Icon name="refresh" size={14} />
                  <span>{checkingProviders ? 'Checking status…' : 'Refresh status'}</span>
                </button>
              </div>

              <div className="space-menu-section">
                <div className="space-menu-label">
                  {chats.length === 0 ? 'No saved chats' : `${chats.length} saved ${chats.length === 1 ? 'chat' : 'chats'}`}
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className="space-menu-item"
                  onClick={exportChats}
                  disabled={chats.length === 0}
                >
                  <Icon name="download" size={14} />
                  <span>Export chats (JSON)</span>
                </button>

                {!confirmClearChats ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="space-menu-item space-menu-item-danger"
                    onClick={() => setConfirmClearChats(true)}
                    disabled={chats.length === 0}
                  >
                    <Icon name="trash" size={14} />
                    <span>Clear all chats</span>
                  </button>
                ) : (
                  <div className="space-confirm" role="group" aria-label="Confirm clearing chats">
                    <span>Delete all {chats.length} {chats.length === 1 ? 'chat' : 'chats'}?</span>
                    <div className="space-confirm-actions">
                      <button type="button" className="space-confirm-cancel" onClick={() => setConfirmClearChats(false)}>
                        Cancel
                      </button>
                      <button type="button" className="space-confirm-delete" onClick={clearAllChats}>
                        Confirm
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="space-menu-section space-menu-section-last">
                <button type="button" role="menuitem" className="space-menu-item" onClick={openProjectModal}>
                  <Icon name="info" size={14} />
                  <span>About Sparrow</span>
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            className="sidebar-footer"
            aria-haspopup="menu"
            aria-expanded={spaceMenuOpen}
            onClick={() => {
              if (spaceMenuOpen) {
                closeSpaceMenu()
              } else {
                setSpaceMenuOpen(true)
              }
            }}
          >
            <div className="profile-avatar">S</div>
            <div className="profile-copy"><span>Personal space</span><small>{getProviderLabel(activeProvider)}</small></div>
            <Icon name="down" size={17} />
          </button>
        </div>
      </aside>

      <section className="main-panel">
        <header className="topbar">
          <button className="icon-button menu-button" aria-label="Open menu" onClick={() => setSidebarOpen(true)}>
            <Icon name="menu" />
          </button>

          <div className="model-picker-wrap" ref={pickerRef}>
            <button
              type="button"
              className="model-picker"
              aria-haspopup="menu"
              aria-expanded={providerMenuOpen}
              onClick={() => setProviderMenuOpen((open) => !open)}
            >
              <span className={`model-dot model-dot-${activeTone}`} />
              <span className="model-picker-label">
                {activeProvider === 'magnitude' ? 'Magnitude' : 'Gemini'}
                <span className="model-picker-sep">·</span>
                <span className="model-picker-sub">{getProviderSummary(activeProvider, activeProviderStatus)}</span>
              </span>
              <Icon name="down" size={15} />
            </button>

            {providerMenuOpen && (
              <div className="provider-menu" role="menu" aria-label="Choose AI provider">
                {['magnitude', 'gemini'].map((providerKey) => {
                  const status = providerInfo?.providers?.[providerKey] ?? null
                  const tone = getStatusTone(providerKey, status)
                  const isSelected = activeProvider === providerKey
                  return (
                    <button
                      key={providerKey}
                      type="button"
                      role="menuitemradio"
                      aria-checked={isSelected}
                      className={`provider-option${isSelected ? ' provider-option-active' : ''}`}
                      onClick={() => handleSelectProvider(providerKey)}
                    >
                      <span className={`model-dot model-dot-${tone}`} />
                      <span className="provider-option-copy">
                        <strong>
                          {getProviderLabel(providerKey)}
                          <span className={`status-badge status-badge-${tone}`}>
                            {getProviderBadgeText(providerKey, status)}
                          </span>
                        </strong>
                        <small>
                          {providerKey === 'magnitude'
                            ? status?.status === 'ready'
                              ? status.model
                              : status?.message || 'Local OpenAI-compatible server'
                            : status?.model || 'gemini-3.5-flash-lite'}
                        </small>
                      </span>
                      {isSelected && <Icon name="check" size={15} />}
                    </button>
                  )
                })}
                <div className="provider-menu-footer">
                  <button
                    type="button"
                    className="provider-refresh"
                    onClick={refreshProviders}
                    disabled={checkingProviders}
                  >
                    <Icon name="refresh" size={14} />
                    <span>{checkingProviders ? 'Checking status...' : 'Refresh status'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {activeProvider === 'gemini' ? (
            <a className="topbar-link" href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer">
              Get an API key <Icon name="arrow" size={14} />
            </a>
          ) : (
            <button
              type="button"
              className="topbar-link topbar-action"
              onClick={refreshProviders}
              disabled={checkingProviders}
            >
              <Icon name="refresh" size={14} />
              <span>{checkingProviders ? 'Checking…' : 'Check Magnitude'}</span>
            </button>
          )}
        </header>

        <div className={`conversation${messages.length === 0 ? ' conversation-empty' : ''}`}>
          {(statusNotice || error) && (
            <div className="notice-stack">
              {statusNotice && (
                <div className={`status-notice status-notice-${providerError ? 'offline' : wakingServer ? 'pending' : activeTone}`} role="status">
                  <span>{statusNotice}</span>
                  {(providerError || activeProvider === 'magnitude') && !wakingServer && (
                    <button type="button" className="notice-retry" onClick={refreshProviders} disabled={checkingProviders}>
                      {checkingProviders ? 'Checking…' : 'Retry'}
                    </button>
                  )}
                </div>
              )}
              {error && <div className="error-notice" role="alert">{error}</div>}
            </div>
          )}

          {messages.length === 0 ? (
            <div className="welcome">
              <div className="welcome-icon"><Icon name="spark" size={26} /></div>
              <p className="eyebrow">A LITTLE HELP GOES A LONG WAY</p>
              <h1>What can I help<br />you <span>figure out?</span></h1>
              <p className="welcome-caption">A thought partner for the big ideas, tiny questions,<br className="desktop-break" /> and everything in between.</p>

              <div className="suggestion-grid">
                {SUGGESTIONS.map((suggestion) => (
                  <button className="suggestion-card" key={suggestion.title} onClick={() => sendMessage(suggestion.prompt)}>
                    <span className="suggestion-icon">{suggestion.icon}</span>
                    <span className="suggestion-copy"><strong>{suggestion.title}</strong><small>{suggestion.prompt}</small></span>
                    <Icon name="arrow" size={16} />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="message-list" aria-live="polite">
              {messages.map((message, index) => (
                <article className={`message message-${message.role}`} key={`${activeId}-${index}`}>
                  <div className={message.role === 'assistant' ? 'message-avatar assistant-avatar' : 'message-avatar user-avatar'}>
                    {message.role === 'assistant' ? <Icon name="spark" size={17} /> : 'S'}
                  </div>
                  <div className="message-body">
                    <div className="message-author">{message.role === 'assistant' ? 'Sparrow' : 'You'}</div>
                    <p>{message.text}</p>
                  </div>
                </article>
              ))}
              {isPending && (
                <article className="message message-assistant">
                  <div className="message-avatar assistant-avatar"><Icon name="spark" size={17} /></div>
                  <div className="message-body">
                    <div className="message-author">Sparrow</div>
                    <div className="typing-indicator"><i /><i /><i /></div>
                    {pendingProvider === 'magnitude' && slowReply && (
                      <p className="slow-hint">Still working — the first local reply may take a minute while Magnitude loads the model.</p>
                    )}
                  </div>
                </article>
              )}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        <footer className="composer-wrap">
          <form className="composer" onSubmit={handleSubmit}>
            <textarea
              aria-label="Message Sparrow"
              ref={textareaRef}
              rows={1}
              placeholder="Ask anything..."
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleKeyDown}
              disabled={Boolean(pendingId)}
            />
            <div className="composer-bottom">
              <div className="composer-hint"><span className="hint-spark">✳</span> Your curious side is welcome here</div>
              <button className="send-button" type="submit" disabled={!draft.trim() || Boolean(pendingId)} aria-label="Send message">
                <Icon name="send" size={17} />
              </button>
            </div>
          </form>
          <p className="disclaimer">Sparrow can make mistakes. Double-check anything important.</p>
        </footer>
      </section>

      {projectModalOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setProjectModalOpen(false)
          }}
        >
          <section className="project-modal" role="dialog" aria-modal="true" aria-labelledby="project-info-title">
            <header className="project-modal-header">
              <div className="project-modal-heading">
                <span className="brand-mark"><Icon name="spark" size={18} /></span>
                <div>
                  <h2 id="project-info-title">{projectInfo.name}</h2>
                  <p>{projectInfo.tagline}</p>
                </div>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Close project info"
                onClick={() => setProjectModalOpen(false)}
              >
                <Icon name="close" />
              </button>
            </header>

            <div className="project-modal-body">
              <p className="project-description">{projectInfo.description}</p>

              <div className="project-badges" aria-label="Configured providers">
                {['magnitude', 'gemini'].map((providerKey) => {
                  const status = providerInfo?.providers?.[providerKey] ?? null
                  const tone = getStatusTone(providerKey, status)
                  return (
                    <span key={providerKey} className={`project-badge project-badge-${tone}`}>
                      <span className={`model-dot model-dot-${tone}`} />
                      <strong>{getProviderLabel(providerKey)}</strong>
                      <span>{getProviderSummary(providerKey, status)}</span>
                    </span>
                  )
                })}
              </div>

              <div className="project-section">
                <h3>Architecture</h3>
                <ul className="project-highlights">
                  {projectInfo.architectureHighlights.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>

              <div className="project-section">
                <h3>Technologies</h3>
                <div className="project-tech-grid">
                  {projectInfo.technologies.map((tech) => (
                    <div className="project-tech-card" key={tech.name}>
                      <strong>{tech.name}</strong>
                      <small>{tech.detail}</small>
                    </div>
                  ))}
                </div>
              </div>

              <div className="project-section">
                <h3>Repository files</h3>
                <div className="project-file-table" role="table" aria-label="Project file list">
                  {projectInfo.files.map((entry) => (
                    <div className="project-file-row" role="row" key={entry.path}>
                      <span className="project-file-path" role="cell">
                        <Icon name={entry.path.endsWith('/') ? 'folder' : 'file'} size={14} />
                        <code>{entry.path}</code>
                      </span>
                      <span className="project-file-role" role="cell">{entry.role}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <footer className="project-modal-footer">
              {projectInfo.repoUrl ? (
                <a
                  className="project-repo-link"
                  href={projectInfo.repoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <Icon name="github" size={16} />
                  <span>Open on GitHub</span>
                  <Icon name="arrow" size={14} />
                </a>
              ) : (
                <div className="project-repo-unlinked">
                  <button type="button" className="project-repo-disabled" disabled>
                    <Icon name="github" size={16} />
                    <span>GitHub Repository (Not linked yet)</span>
                  </button>
                  <small>
                    Push this repo to GitHub and set <code>VITE_GITHUB_REPO_URL</code> in <code>.env</code> (never put secrets in <code>VITE_*</code>).
                  </small>
                </div>
              )}
            </footer>
          </section>
        </div>
      )}
    </main>
  )
}

export default App
