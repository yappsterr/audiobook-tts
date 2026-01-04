import { useEffect, useRef, useState } from 'react'
import { clamp } from './utils'

export const HANDLE_W = 10
export const LEFT_MIN = 320
export const RIGHT_MIN = 340
export const CENTER_MIN = 520

type DragState = {
  which: 'left' | 'right'
  startX: number
  startLeft: number
  startRight: number
  containerW: number
}

export function useResizableColumns() {
  const splitRef = useRef<HTMLDivElement | null>(null)

  const [leftW, setLeftW] = useState<number>(() => {
    try {
      if (typeof window === 'undefined') return 420
      const v = Number(window.localStorage.getItem('chapter_split_left_w') || '')
      return Number.isFinite(v) && v > 0 ? v : 420
    } catch {
      return 420
    }
  })

  const [rightW, setRightW] = useState<number>(() => {
    try {
      if (typeof window === 'undefined') return 440
      const v = Number(window.localStorage.getItem('chapter_split_right_w') || '')
      return Number.isFinite(v) && v > 0 ? v : 440
    } catch {
      return 440
    }
  })

  const leftWRef = useRef(leftW)
  const rightWRef = useRef(rightW)
  useEffect(() => {
    leftWRef.current = leftW
  }, [leftW])
  useEffect(() => {
    rightWRef.current = rightW
  }, [rightW])

  const dragRef = useRef<DragState | null>(null)

  function persistSplitWidths(lw: number, rw: number) {
    try {
      if (typeof window === 'undefined') return
      window.localStorage.setItem('chapter_split_left_w', String(Math.round(lw)))
      window.localStorage.setItem('chapter_split_right_w', String(Math.round(rw)))
    } catch {
      // ignore
    }
  }

  function startDrag(which: 'left' | 'right', clientX: number) {
    const el = splitRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()

    dragRef.current = {
      which,
      startX: clientX,
      startLeft: leftWRef.current,
      startRight: rightWRef.current,
      containerW: rect.width,
    }

    try {
      document.body.style.userSelect = 'none'
      document.body.style.cursor = 'col-resize'
    } catch {
      // ignore
    }

    const onMove = (ev: PointerEvent) => {
      const d = dragRef.current
      if (!d) return
      const delta = ev.clientX - d.startX
      const containerW = d.containerW

      if (d.which === 'left') {
        const maxLeft = containerW - d.startRight - CENTER_MIN - HANDLE_W * 2
        const next = clamp(d.startLeft + delta, LEFT_MIN, Math.max(LEFT_MIN, maxLeft))
        setLeftW(next)
      } else {
        const maxRight = containerW - d.startLeft - CENTER_MIN - HANDLE_W * 2
        const next = clamp(d.startRight - delta, RIGHT_MIN, Math.max(RIGHT_MIN, maxRight))
        setRightW(next)
      }
    }

    const onUp = () => {
      dragRef.current = null
      try {
        document.body.style.userSelect = ''
        document.body.style.cursor = ''
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      persistSplitWidths(leftWRef.current, rightWRef.current)
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  useEffect(() => {
    const onResize = () => {
      const el = splitRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const containerW = rect.width

      const maxLeft = containerW - rightWRef.current - CENTER_MIN - HANDLE_W * 2
      const clLeft = clamp(leftWRef.current, LEFT_MIN, Math.max(LEFT_MIN, maxLeft))

      const maxRight = containerW - clLeft - CENTER_MIN - HANDLE_W * 2
      const clRight = clamp(rightWRef.current, RIGHT_MIN, Math.max(RIGHT_MIN, maxRight))

      if (clLeft !== leftWRef.current) setLeftW(clLeft)
      if (clRight !== rightWRef.current) setRightW(clRight)
    }

    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  return { splitRef, leftW, rightW, startDrag }
}
