import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

export function sessionCanvasDir(sessionId, home = homedir()) {
  const id = String(sessionId || 'current').replace(/[^A-Za-z0-9._-]/g, '_') || 'current'
  return join(home, '.dsh', 'canvases', id)
}

export function projectCanvasDir(cwd) {
  if (!cwd) return ''
  return join(resolve(cwd), '.dsh', 'canvases')
}

export function isInside(root, path) {
  if (!root || !path) return false
  const rel = relative(resolve(root), resolve(path))
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}
