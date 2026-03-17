import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'

export type NotificationTone = 'info' | 'success' | 'warning' | 'error'

export type NotificationItem = {
  id: string
  title?: string
  message: string
  tone: NotificationTone
  timeoutMs: number
}

type NotifyInput = {
  title?: string
  message: string
  tone?: NotificationTone
  timeoutMs?: number
}

type NotificationContextValue = {
  notify: (input: NotifyInput) => void
}

const NotificationContext = createContext<NotificationContextValue | null>(null)

function nextId() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `notice_${Date.now()}_${Math.random().toString(36).slice(2)}`
}

function toneDefaults(tone: NotificationTone) {
  if (tone === 'error') return { timeoutMs: 8000 }
  if (tone === 'warning') return { timeoutMs: 6000 }
  return { timeoutMs: 4500 }
}

export function NotificationProvider(props: { children: ReactNode }) {
  const { children } = props
  const [items, setItems] = useState<NotificationItem[]>([])

  const dismiss = useCallback((id: string) => {
    setItems((prev) => prev.filter((n) => n.id !== id))
  }, [])

  const notify = useCallback((input: NotifyInput) => {
    const tone: NotificationTone = input.tone || 'info'
    const defaults = toneDefaults(tone)
    const timeoutMs = input.timeoutMs  -  defaults.timeoutMs
    const id = nextId()
    const item: NotificationItem = {
      id,
      title: input.title,
      message: input.message,
      tone,
      timeoutMs,
    }

    setItems((prev) => [...prev, item])
    window.setTimeout(() => dismiss(id), timeoutMs)
  }, [dismiss])

  const value = useMemo(() => ({ notify }), [notify])

  return (
    <NotificationContext.Provider value={value}>
      {children}
      <NotificationCenter items={items} onDismiss={dismiss} />
    </NotificationContext.Provider>
  )
}

export function useNotifications(): NotificationContextValue {
  const ctx = useContext(NotificationContext)
  if (!ctx) {
    throw new Error('useNotifications must be used within NotificationProvider')
  }
  return ctx
}

function NotificationCenter(props: { items: NotificationItem[]; onDismiss: (id: string) => void }) {
  const { items, onDismiss } = props

  return (
    <div className="notify-stack">
      {items.map((item) => (
        <div key={item.id} className={`notify notify-${item.tone}`}>
          <div className="notify-head">
            <div>
              {item.title ? <div className="notify-title">{item.title}</div> : null}
              <div className="notify-message">{item.message}</div>
            </div>
            <button type="button" className="notify-close" onClick={() => onDismiss(item.id)} aria-label="Dismiss">
              x
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
