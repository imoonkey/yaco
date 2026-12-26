import { useRef, useEffect, useLayoutEffect, useState, useCallback, useMemo, forwardRef, useImperativeHandle, memo } from 'react'
import { Tree } from 'react-arborist'
import { toast } from 'sonner'
import { moveFile, renameFile, deleteFile, restoreFile, createFile, createDir, revealInFinder } from '../hooks/useApi'
import { writeTextToClipboard } from '../lib/clipboard'
import { openFolders } from '../lib/openFolders'
import { ConfirmDialog } from './ConfirmDialog'
import { Menu, MenuItem, MenuDivider } from './Menu'
import { useContextMenu } from './useContextMenu'
import { useIsMobile, useIsTouch } from '../hooks/useIsMobile'
import type { FileNode } from '../types'
import { FileNodeRenderer } from './fileExplorerNode'
import { ExplorerContext } from './explorerContext'
import { NoAnswerError, toastFailure } from '../lib/write'
import { ApiError } from '../lib/apiError'

/** In the order of the server. */
function insertNode(nodes: FileNode[], node: FileNode): FileNode[] {
  const isDir = (n: FileNode) => n.type === 'dir'
  const at = nodes.findIndex(n => isDir(n) === isDir(node) ? n.name.localeCompare(node.name) > 0 : isDir(node))
  return at < 0 ? [...nodes, node] : [...nodes.slice(0, at), node, ...nodes.slice(at)]
}

function addNodeToTree(nodes: FileNode[], node: FileNode, parentPath: string): FileNode[] {
  if (!parentPath) return insertNode(nodes, node)
  return nodes.map(n => {
    if (n.path === parentPath && n.type === 'dir') return { ...n, children: insertNode(n.children ?? [], node) }
    return parentPath.startsWith(`${n.path}/`) && n.children ? { ...n, children: addNodeToTree(n.children, node, parentPath) } : n
  })
}

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

/** How many files the question before a delete names. */
const NAMED = 5

const UNDO_DELETE_MS = 8000

/** What cannot go to the trash. `entry` is for `deleteFile`. */
interface Refused { path: string; folder: boolean; entry: string }

const nameOf = (path: string) => path.split('/').pop()

/** What is in a selected folder goes with that folder. */
const topLevel = (paths: string[]) => paths.filter(path => !paths.some(other => path.startsWith(`${other}/`)))

/** The failure to tell of: that nothing is known of one matters most. */
const worst = (failures: unknown[]) => failures.find(e => e instanceof NoAnswerError) ?? failures[0]

function renameNodeInTree(nodes: FileNode[], oldPath: string, newPath: string): FileNode[] {
  const newName = newPath.split('/').pop() || ''
  return nodes.map(n => {
    if (n.path === oldPath) {
      const updated: FileNode = { ...n, path: newPath, name: newName }
      if (n.children) {
        updated.children = repathChildren(n.children, oldPath, newPath)
      }
      return updated
    }
    if (n.children) {
      return { ...n, children: renameNodeInTree(n.children, oldPath, newPath) }
    }
    return n
  })
}

function repathChildren(nodes: FileNode[], oldPrefix: string, newPrefix: string): FileNode[] {
  return nodes.map(n => {
    const newNodePath = newPrefix + n.path.slice(oldPrefix.length)
    const updated: FileNode = { ...n, path: newNodePath }
    if (n.children) {
      updated.children = repathChildren(n.children, oldPrefix, newPrefix)
    }
    return updated
  })
}

function removeNodeFromTree(nodes: FileNode[], path: string): FileNode[] {
  return nodes.filter(n => n.path !== path).map(n => {
    if (n.children) return { ...n, children: removeNodeFromTree(n.children, path) }
    return n
  })
}

function moveNodeInTree(nodes: FileNode[], sourcePath: string, destDir: string): FileNode[] | null {
  let sourceNode: FileNode | null = null
  function findAndRemove(ns: FileNode[]): FileNode[] {
    return ns.filter(n => {
      if (n.path === sourcePath) { sourceNode = n; return false }
      return true
    }).map(n => n.children ? { ...n, children: findAndRemove(n.children) } : n)
  }
  const trimmed = findAndRemove(nodes)
  if (!sourceNode) return null

  const name = (sourceNode as FileNode).name
  const newPath = destDir ? `${destDir}/${name}` : name
  const movedNode: FileNode = { ...(sourceNode as FileNode), path: newPath }
  if (movedNode.children) {
    movedNode.children = repathChildren(movedNode.children, sourcePath, newPath)
  }

  return addNodeToTree(trimmed, movedNode, destDir)
}

export interface FileExplorerHandle {
  createFile: (parentPath?: string) => void
  createFolder: (parentPath?: string) => void
  expandToPath: (folderPath: string) => void
  collapseAll: () => void
}

interface FileExplorerProps {
  projectName: string
  projectPath: string
  worktree?: string | null
  tree: FileNode[] | null
  gitMap: Map<string, string>
  gitFolders: Set<string>
  selectedFile: string | null
  onSelectFile: (path: string) => void
  onPreviewFile?: (path: string) => void
  onOpenBeside?: (path: string) => void
  onExpandDir?: (path: string) => void
  onFocusExplorer: () => void
  onContextFolder?: (path: string) => void
  onNodeFocused?: (path: string) => void
  // The answer can come after a worktree switch, so these name the worktree of the change.
  onFileRenamed?: (oldPath: string, newPath: string, worktree: string | null) => void
  onFileDeleted?: (path: string, worktree: string | null) => void
  patchTree?: (fn: (prev: FileNode[] | null) => FileNode[] | null) => void
  refreshTree?: () => void | Promise<void>
}

const FileExplorerInner = forwardRef<FileExplorerHandle, FileExplorerProps>(
function FileExplorer({ projectName, projectPath, worktree, tree, gitMap, gitFolders, selectedFile, onSelectFile, onPreviewFile, onOpenBeside, onExpandDir, onFocusExplorer, onContextFolder, onNodeFocused, onFileRenamed, onFileDeleted, patchTree, refreshTree }, ref) {
  const containerRef = useRef<HTMLDivElement>(null)
  const resizeObserverRef = useRef<ResizeObserver | null>(null)
  const rafIdRef = useRef<number | null>(null)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const treeRef = useRef<any>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const isTouch = useIsTouch()
  const isMobile = useIsMobile()
  const menu = useContextMenu()
  const [menuTarget, setMenuTarget] = useState<{ path: string; type: 'file' | 'dir' } | null>(null)
  const [pendingCreate, setPendingCreate] = useState<{ path: string; type: 'file' | 'dir' } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<Refused[] | null>(null)
  const pendingRef = useRef(pendingCreate)
  pendingRef.current = pendingCreate

  // A worktree switch does not remount. Before the next paint, close the menu, the input and the
  // confirmation of the old worktree: they would now change files of the new one.
  const worktreeRef = useRef(worktree)
  useLayoutEffect(() => {
    worktreeRef.current = worktree
    setMenuTarget(null)
    setConfirmDelete(null)
    setPendingCreate(null)
    pendingRef.current = null
    menu.close()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [worktree])

  const cancelCreate = useCallback(() => {
    pendingRef.current = null
    setPendingCreate(null)
  }, [])

  const measureContainer = useCallback((node?: HTMLDivElement | null) => {
    const container = node ?? containerRef.current
    if (!container) return
    const { width, height } = container.getBoundingClientRect()
    const next = {
      width: Math.round(width),
      height: Math.round(height),
    }
    setSize(current => current.width === next.width && current.height === next.height ? current : next)
  }, [])

  const setContainerNode = useCallback((node: HTMLDivElement | null) => {
    if (rafIdRef.current != null) {
      window.cancelAnimationFrame(rafIdRef.current)
      rafIdRef.current = null
    }
    resizeObserverRef.current?.disconnect()
    containerRef.current = node
    if (!node) return
    measureContainer(node)
    resizeObserverRef.current = new ResizeObserver(() => measureContainer(node))
    resizeObserverRef.current.observe(node)
    rafIdRef.current = window.requestAnimationFrame(() => measureContainer(node))
  }, [measureContainer])

  useEffect(() => () => {
    resizeObserverRef.current?.disconnect()
    if (rafIdRef.current != null) {
      window.cancelAnimationFrame(rafIdRef.current)
    }
  }, [])

  useEffect(() => {
    if (!treeRef.current) return
    if (selectedFile) {
      const node = treeRef.current.get(selectedFile)
      if (node) {
        if (!node.isSelected) treeRef.current.select(node, { focus: false }) // The editor or the terminal keeps it.
        let parent = node.parent
        while (parent) {
          if (!parent.isOpen) parent.open()
          parent = parent.parent
        }
      }
    } else {
      treeRef.current.deselectAll()
    }
  }, [selectedFile])

  const bindContextMenu = (path: string, type: 'file' | 'dir') =>
    menu.bind(() => setMenuTarget({ path, type }))

  const reportContextFolder = useCallback((path: string, type: 'file' | 'dir') => {
    const folder = type === 'dir' ? path : parentOf(path)
    onContextFolder?.(folder)
    onNodeFocused?.(path)
  }, [onContextFolder, onNodeFocused])

  const handleRename = useCallback(async (path: string) => {
    menu.close()
    const node = treeRef.current?.get(path)
    if (node) node.edit()
  }, [menu])

  /** Only of rows on screen: the tree also keeps the selection in a closed folder. */
  const selectedPaths = (): string[] => (treeRef.current?.selectedNodes ?? []).map((node: { id: string }) => node.id)

  const undoDelete = useCallback(async (trashed: { path: string; id: string }[]) => {
    const failures: { path: string; err: unknown }[] = []
    await Promise.all(trashed.map(async ({ path, id }) => {
      try {
        await restoreFile(projectName, id, worktree)
      } catch (err) {
        failures.push({ path, err })
      }
    }))
    if (failures.length) {
      toastFailure(failures.length === 1 ? `undo the delete of ${failures[0]!.path}` : `undo ${failures.length} of ${trashed.length} deletes`, worst(failures.map(({ err }) => err)))
    }
    void refreshTree?.()
  }, [projectName, worktree, refreshTree])

  const deleteItems = useCallback(async (items: { path: string; entry?: string }[]) => {
    const paths = items.map(({ path }) => path)
    const isGone = (id: string) => paths.some(path => id === path || id.startsWith(`${path}/`))
    const visible: { id: string }[] = treeRef.current?.visibleNodes ?? []
    const last = visible.findLastIndex(({ id }) => isGone(id))
    const next = visible.slice(last + 1)[0] ?? visible.findLast(({ id }) => !isGone(id))
    // After the menu or the dialog, which gives the focus back to the row that is gone.
    if (next) setTimeout(() => treeRef.current?.focus(next.id))
    patchTree?.(prev => prev && paths.reduce(removeNodeFromTree, prev))
    const trashed: { path: string; id: string }[] = []
    const refused: Refused[] = []
    const failures: unknown[] = []
    await Promise.all(items.map(async ({ path, entry }) => {
      try {
        const { undo } = await deleteFile(projectName, path, worktree, entry)
        onFileDeleted?.(path, worktree ?? null)
        if (undo) trashed.push({ path, id: undo })
      } catch (err) {
        if (err instanceof ApiError && err.body.noTrash) refused.push({ path, folder: err.body.folder === true, entry: String(err.body.entry) })
        else failures.push(err)
      }
    }))
    // The question would be about the files of another worktree.
    if (refused.length && worktreeRef.current !== worktree) failures.push(...refused.splice(0).map(() => new Error('it cannot go to the trash')))
    if (trashed.length) {
      toast.message(trashed.length === 1 ? `Moved “${nameOf(trashed[0]!.path)}” to the trash` : `Moved ${trashed.length} items to the trash`, {
        duration: UNDO_DELETE_MS,
        // The place of the other notices has the buttons of the session list in this pane.
        ...(isMobile && { position: 'bottom-center' }),
        action: { label: 'Undo', onClick: () => void undoDelete(trashed) },
      })
    }
    if (failures.length) toastFailure(paths.length === 1 ? `delete ${paths[0]}` : `delete ${failures.length} of ${paths.length} items`, worst(failures))
    if (refused.length) setConfirmDelete(refused)
    if (failures.length || refused.length) void refreshTree?.()
  }, [projectName, worktree, patchTree, refreshTree, onFileDeleted, undoDelete, isMobile])

  const handleDelete = useCallback((path: string) => {
    menu.close()
    const selected = selectedPaths()
    void deleteItems(topLevel(selected.includes(path) ? selected : [path]).map(path => ({ path })))
  }, [menu, deleteItems])

  const handleCopyRelativePath = useCallback((path: string) => {
    menu.close()
    void writeTextToClipboard(path)
  }, [menu])

  const handleCopyAbsolutePath = useCallback((path: string) => {
    menu.close()
    const root = worktree ?? projectPath
    void writeTextToClipboard(`${root}/${path}`)
  }, [menu, projectPath, worktree])

  const handleReveal = useCallback((path: string) => {
    menu.close()
    void revealInFinder(projectName, path, worktree)
  }, [projectName, worktree, menu])

  const onMove = useCallback(async ({ dragIds, parentId }: { dragIds: string[]; parentId: string | null; index: number }) => {
    if (!dragIds.length) return
    const destDir = parentId || ''
    const moves = topLevel(dragIds).filter(source => parentOf(source) !== destDir).map(source => ({
      source,
      expectedNew: `${destDir && `${destDir}/`}${source.split('/').pop()}`,
    }))
    if (!moves.length) return
    patchTree?.(prev => {
      if (!prev) return prev
      let next = prev
      for (const m of moves) next = moveNodeInTree(next, m.source, destDir) ?? next
      return next
    })
    // Only a move that worked retargets open tabs: a name that is taken can be open too.
    const failures: unknown[] = []
    await Promise.all(moves.map(async (m) => {
      try {
        await moveFile(projectName, m.source, destDir, worktree)
        onFileRenamed?.(m.source, m.expectedNew, worktree ?? null)
      } catch (err) {
        failures.push(err)
      }
    }))
    if (failures.length) {
      toastFailure(moves.length === 1 ? 'move' : `move ${failures.length} of ${moves.length} items`, worst(failures))
      void refreshTree?.()
    }
  }, [projectName, worktree, patchTree, refreshTree, onFileRenamed])

  // Not through the `onCreate` of the tree: with it the letter `a` makes a file, and does not go to
  // the next name with an `a`.
  const startCreate = useCallback((type: 'file' | 'dir', parentPath: string) => {
    menu.close()
    const segments = parentPath ? parentPath.split('/') : []
    segments.forEach((_, i) => treeRef.current?.open(segments.slice(0, i + 1).join('/')))
    // crypto.randomUUID requires a secure context — falls back for plain-HTTP LAN access
    const rand = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    const tempId = `\0new:${rand}`
    const pending = { path: parentPath ? `${parentPath}/${tempId}` : tempId, type }
    pendingRef.current = pending
    setPendingCreate(pending)
    setTimeout(() => treeRef.current?.edit(pending.path))
  }, [menu])

  const onRename = useCallback(async ({ id, name }: { id: string; name: string }) => {
    const pending = pendingRef.current
    if (pending && id === pending.path) {
      pendingRef.current = null
      setPendingCreate(null)
      if (!isUsableName(name)) return
      const parentPath = parentOf(id)
      const fullPath = parentPath ? `${parentPath}/${name}` : name
      patchTree?.(prev => prev && addNodeToTree(prev, { name, path: fullPath, type: pending.type, ...(pending.type === 'dir' && { children: [] }) }, parentPath))
      try {
        if (pending.type === 'dir') {
          await createDir(projectName, fullPath, worktree)
        } else {
          await createFile(projectName, fullPath, worktree)
          if (worktreeRef.current === worktree) onSelectFile(fullPath)
        }
      } catch (err) {
        toastFailure('create', err)
        void refreshTree?.()
      }
      return
    }
    if (!isUsableName(name)) return
    const oldPath = id
    const parent = parentOf(oldPath)
    const newPath = parent ? `${parent}/${name}` : name
    if (newPath === oldPath) return
    patchTree?.(prev => prev ? renameNodeInTree(prev, oldPath, newPath) : prev)
    try {
      await renameFile(projectName, oldPath, newPath, worktree)
      onFileRenamed?.(oldPath, newPath, worktree ?? null)
    } catch (err) {
      toastFailure('rename', err)
      void refreshTree?.()
    }
  }, [projectName, worktree, onSelectFile, patchTree, refreshTree, onFileRenamed])

  const treeData = useMemo(() => {
    if (!tree) return null
    if (!pendingCreate) return tree
    return addNodeToTree(tree, { name: '', path: pendingCreate.path, type: pendingCreate.type }, parentOf(pendingCreate.path))
  }, [tree, pendingCreate])

  // Only on the first load, where an old offset leaves an empty gap; later the tree changes with
  // each change on disk.
  const hadTreeRef = useRef(!!tree)
  useEffect(() => {
    if (!hadTreeRef.current && tree && treeRef.current?.list?.current) {
      treeRef.current.list.current.scrollTo(0)
    }
    hadTreeRef.current = !!tree
  }, [tree])

  useImperativeHandle(ref, () => ({
    createFile: (parentPath) => startCreate('file', parentPath ?? ''),
    createFolder: (parentPath) => startCreate('dir', parentPath ?? ''),
    expandToPath: (folderPath) => {
      if (!treeRef.current) return
      const parts = folderPath.split('/')
      for (let i = 1; i <= parts.length; i++) {
        treeRef.current.open(parts.slice(0, i).join('/'))
      }
      // Select after re-render so the target node is in the visible list
      setTimeout(() => {
        const target = treeRef.current?.get(folderPath)
        if (target) {
          target.select()
          target.focus()
        }
      })
    },
    collapseAll: () => {
      treeRef.current?.closeAll()
      openFolders(projectName, worktree).clear()
    },
  }), [startCreate, projectName, worktree])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!treeRef.current || treeRef.current.isEditing) return
    const isDelete = e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey)
    if (!isDelete && e.key !== 'F2' && e.key !== 'Enter') return
    // The row with the focus can be another one than the highlighted ones.
    const selected = selectedPaths()
    if (isDelete && selected.length > 0) handleDelete(selected[0])
    else if (!isDelete && selected.length === 1) void handleRename(selected[0])
    e.preventDefault()
    e.stopPropagation()
  }

  const ctxParent = menuTarget
    ? (menuTarget.type === 'dir' ? menuTarget.path : parentOf(menuTarget.path))
    : ''

  return (
    <ExplorerContext.Provider value={{ gitMap, gitFolders, bindContextMenu, reportContextFolder, onPreviewFile, onPinFile: onSelectFile, pendingNewId: pendingCreate?.path ?? null, cancelCreate }}>
      <div ref={setContainerNode} className="flex-1 min-h-0 min-w-0 overflow-hidden" onMouseDown={onFocusExplorer} onFocus={onFocusExplorer} onKeyDownCapture={handleKeyDown}>
        {!treeData || size.height < 1 ? (
          <div className="px-3 py-2 flex flex-col gap-2.5">
            <div className="skeleton-row" style={{ width: '60%' }} />
            <div className="skeleton-row" style={{ width: '45%', marginLeft: 12 }} />
            <div className="skeleton-row" style={{ width: '70%', marginLeft: 12 }} />
            <div className="skeleton-row" style={{ width: '40%' }} />
          </div>
        ) : (
          <Tree
            key={worktree ?? ''}
            ref={treeRef}
            data={treeData}
            idAccessor="path"
            childrenAccessor="children"
            width={size.width}
            height={size.height}
            // 26 is `--touch-row`; the list needs a number.
            rowHeight={isTouch ? 26 : 22}
            indent={12}
            openByDefault={false}
            initialOpenState={Object.fromEntries([...openFolders(projectName, worktree)].map(path => [path, true]))}
            selectionFollowsFocus
            onToggle={(id) => {
              const isOpen = treeRef.current?.isOpen(id)
              openFolders(projectName, worktree)[isOpen ? 'add' : 'delete'](id)
              if (isOpen) onExpandDir?.(id)
            }}
            onFocus={(node) => reportContextFolder(node.data.path, node.data.type)}
            onMove={onMove}
            onRename={onRename}
            onActivate={(node) => {
              if (node.data.type === 'file') {
                onSelectFile(node.data.path)
              }
            }}
          >
            {FileNodeRenderer}
          </Tree>
        )}
      </div>

      {menu.position && menuTarget && (
        <Menu position={menu.position} exiting={menu.exiting} armed={menu.armed} focusOnOpen={menu.focusOnOpen} onExitDone={menu.onExitDone}>
          {onOpenBeside && !isMobile && menuTarget.type === 'file' && (
            <>
              <MenuItem label="Open beside" onClick={() => { menu.close(); onOpenBeside(menuTarget.path) }} />
              <MenuDivider />
            </>
          )}
          <MenuItem label="New File" onClick={() => startCreate('file', ctxParent)} />
          <MenuItem label="New Folder" onClick={() => startCreate('dir', ctxParent)} />
          <MenuDivider />
          <MenuItem label="Rename" onClick={() => handleRename(menuTarget.path)} />
          <MenuItem label="Delete" danger onClick={() => handleDelete(menuTarget.path)} />
          <MenuDivider />
          <MenuItem label="Copy Relative Path" onClick={() => handleCopyRelativePath(menuTarget.path)} />
          <MenuItem label="Copy Absolute Path" onClick={() => handleCopyAbsolutePath(menuTarget.path)} />
          <MenuItem label="Reveal in Finder" onClick={() => handleReveal(menuTarget.path)} />
        </Menu>
      )}

      {confirmDelete && (
        <ConfirmDialog
          title={confirmDelete.length > 1
            ? `Delete ${confirmDelete.length} items?`
            : `Delete ${confirmDelete[0]!.folder ? 'the folder ' : ''}“${nameOf(confirmDelete[0]!.path)}”${confirmDelete[0]!.folder ? ' with all in it' : ''}?`}
          description={confirmDelete.length > 1
            ? `${confirmDelete.slice(0, NAMED).map(({ path }) => path).join(', ')}${confirmDelete.length > NAMED ? ` and ${confirmDelete.length - NAMED} more` : ''}.${confirmDelete.some(({ folder }) => folder) ? ' A folder goes with all in it.' : ''} They cannot go to the trash, so this cannot be undone.`
            : 'It cannot go to the trash, so this cannot be undone.'}
          confirmLabel="Delete"
          danger
          onConfirm={() => void deleteItems(confirmDelete)}
          onClose={() => setConfirmDelete(null)}
        />
      )}
    </ExplorerContext.Provider>
  )
})

/** An empty name is how the user cancels. */
function isUsableName(name: string): boolean {
  if (!name.trim()) return false
  if (!name.includes('/') && name !== '.' && name !== '..') return true
  toast.error(`“${name}” cannot be a name`, { description: 'Use a name without “/” that is not “.” or “..”.' })
  return false
}

export const FileExplorer = memo(FileExplorerInner) as typeof FileExplorerInner
