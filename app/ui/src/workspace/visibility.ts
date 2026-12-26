/** While this session is visible, `useAttention` holds its interrupts back and marks it as read. */
export type WorkspaceVisibilityReport = {
  /** The project of the attached session, which can be another one than the open project. */
  projectName: string
  attachedSession: string | null
  terminalVisible: boolean
}

/** `token` makes a second request for the same session a new one. */
export type AttachSessionIntent = {
  /** `Date.now()` of the request. */
  token: number
  projectName: string
  sessionName: string | undefined
  /** What to show when the session does not live. */
  taskId?: string
}
