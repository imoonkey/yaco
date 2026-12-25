import { useCallback, useEffect } from 'react'
import { Bell, Volume2, VolumeX } from 'lucide-react'
import { BadgeCount } from './BadgeCount'
import { NotificationPanel } from './NotificationPanel'
import type { AttentionItem, AttentionSnapshot } from '../hooks/useAttention'
import type { VoiceReadback } from '../hooks/useSpeech'

export function NotificationBell({
  snapshot,
  onItemClick,
  onWriteAnswer,
  ackSession,
  ackTask,
  dismissNeedsYou,
  clear,
  requestPermission,
  voiceReadback,
  open,
  onOpenChange,
  size = 15,
}: {
  snapshot: AttentionSnapshot
  onItemClick: (item: AttentionItem) => void
  onWriteAnswer: (item: AttentionItem) => void
  ackSession: (project: string, sessionName: string) => void
  ackTask: (project: string, taskId: string) => void
  dismissNeedsYou: (item: AttentionItem) => void
  clear: (project: string) => void
  requestPermission: () => void
  voiceReadback: VoiceReadback
  open: boolean
  onOpenChange: (open: boolean) => void
  size?: number
}) {
  // The panel tells of a close only at the end of its animation, and a change of project can
  // unmount the bell before that.
  useEffect(() => () => onOpenChange(false), [onOpenChange])

  const ackReady = useCallback((item: AttentionItem) => {
    if (item.group !== 'ready') return
    const s = item.subject
    if (s.kind === 'session') ackSession(s.project, s.sessionName)
    else if (s.kind === 'task') ackTask(s.project, s.taskId)
  }, [ackSession, ackTask])

  const handleItemClick = useCallback((item: AttentionItem) => {
    ackReady(item)
    if (item.subject.kind === 'sessions') return
    onItemClick(item)
    onOpenChange(false)
  }, [ackReady, onItemClick, onOpenChange])

  // Row by row, not an ack of the project: that would also suppress a block that escalates later.
  const handleMarkAllRead = useCallback(() => {
    for (const item of snapshot.needsYou) if (!item.ask) dismissNeedsYou(item)
    for (const item of snapshot.ready) {
      const s = item.subject
      if (s.kind === 'session') ackSession(s.project, s.sessionName)
      else if (s.kind === 'task') ackTask(s.project, s.taskId)
    }
  }, [snapshot.needsYou, snapshot.ready, dismissNeedsYou, ackSession, ackTask])

  const toggleOpen = useCallback(() => {
    // Browsers ask for this permission only after a gesture of the user.
    requestPermission()
    onOpenChange(!open)
  }, [requestPermission, onOpenChange, open])

  return (
    <>
      {voiceReadback.supported && (
        <button
          type="button"
          onClick={() => voiceReadback.setEnabled(!voiceReadback.enabled)}
          className="touch-reach chrome-icon-btn flex items-center justify-center cursor-pointer w-7 h-7 rounded"
          aria-pressed={voiceReadback.enabled}
          aria-label="Read notifications aloud"
          title={voiceReadback.enabled ? 'Read notifications aloud: on' : 'Read notifications aloud: off'}
          style={voiceReadback.enabled ? { color: 'var(--sol-blue)' } : undefined}
        >
          {voiceReadback.enabled ? <Volume2 size={size} /> : <VolumeX size={size} />}
        </button>
      )}
      <span className="relative flex items-center">
        <button
          className="touch-reach chrome-icon-btn flex items-center justify-center cursor-pointer w-7 h-7 rounded"
          onClick={toggleOpen}
          title="Notifications"
          aria-label="Notifications"
        >
          <Bell size={size} />
        </button>
        <BadgeCount
          count={snapshot.global.count}
          color={snapshot.global.color}
          className="absolute -top-0.5 -right-1 px-0.5 pointer-events-none"
        />
        {open && (
          <NotificationPanel
            snapshot={snapshot}
            onClickItem={handleItemClick}
            onDismissNeedsYou={dismissNeedsYou}
            onWriteAnswer={onWriteAnswer}
            onClear={clear}
            onMarkAllRead={handleMarkAllRead}
            onClose={() => onOpenChange(false)}
          />
        )}
      </span>
    </>
  )
}
