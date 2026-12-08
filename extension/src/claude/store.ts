// Everything the office knows about Claude Code, read from its own folder (`~/.claude`).
// Read-only: nothing here writes, and secrets files (`sessions/*.key`) are never opened.
import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { readTranscript, type TranscriptState } from './transcript.ts'

export function claudeHome(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return env.CLAUDE_CONFIG_DIR || join(home, '.claude')
}

/** A running Claude Code process, from `~/.claude/sessions/<pid>.json`. */
export interface LiveSession {
  pid: number
  sessionId: string
  cwd: string
  name: string
  status: string
  entrypoint: string
  statusUpdatedAt: number
}

export interface SubagentInfo {
  id: string
  agentType: string
  description: string
  model?: string
  finished: boolean
  transcript?: TranscriptState
  modifiedMs: number
}

export interface TranscriptInfo {
  path: string
  project: string
  sessionId: string
  modifiedMs: number
  subagent: boolean
  /** For a subagent: the session that started it. */
  parent?: string
  state: TranscriptState
}

export interface ClaudeData {
  home: string
  available: boolean
  error?: string
  live: LiveSession[]
  /** Transcripts touched in the last 31 days, newest first (sessions and subagents). */
  transcripts: TranscriptInfo[]
  subagents: Map<string, SubagentInfo[]>
  readAt: string
}

const WINDOW_MS = 31 * 24 * 60 * 60 * 1000

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

async function readJson(path: string): Promise<Record<string, unknown> | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown> } catch { return undefined }
}

async function liveSessions(home: string): Promise<LiveSession[]> {
  let names: string[]
  try { names = await readdir(join(home, 'sessions')) } catch { return [] }
  const sessions: LiveSession[] = []
  for (const name of names.filter((file) => /^\d+\.json$/.test(file))) {
    const raw = await readJson(join(home, 'sessions', name))
    if (!raw || typeof raw.sessionId !== 'string' || typeof raw.pid !== 'number' || !alive(raw.pid)) continue
    sessions.push({
      pid: raw.pid,
      sessionId: raw.sessionId,
      cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
      name: typeof raw.name === 'string' && raw.name ? raw.name : basename(String(raw.cwd ?? 'claude')),
      status: typeof raw.status === 'string' ? raw.status : 'unknown',
      entrypoint: typeof raw.entrypoint === 'string' ? raw.entrypoint : 'cli',
      statusUpdatedAt: typeof raw.statusUpdatedAt === 'number' ? raw.statusUpdatedAt : 0,
    })
  }
  // One entry per session (a resumed session can leave an older record behind).
  const latest = new Map<string, LiveSession>()
  for (const session of sessions) if ((latest.get(session.sessionId)?.statusUpdatedAt ?? -1) < session.statusUpdatedAt) latest.set(session.sessionId, session)
  return [...latest.values()].sort((a, b) => a.name.localeCompare(b.name))
}

async function subagentsOf(project: string, sessionDir: string, parent: string, now: number): Promise<{ infos: SubagentInfo[]; transcripts: TranscriptInfo[] }> {
  const folder = join(sessionDir, 'subagents')
  let names: string[]
  try { names = await readdir(folder) } catch { return { infos: [], transcripts: [] } }
  const infos: SubagentInfo[] = []
  const transcripts: TranscriptInfo[] = []
  for (const name of names.filter((file) => file.endsWith('.jsonl'))) {
    const id = name.slice(0, -'.jsonl'.length)
    const path = join(folder, name)
    const info = await stat(path).catch(() => undefined)
    if (!info || now - info.mtimeMs > WINDOW_MS) continue
    const state = await readTranscript(path, info.size, info.mtimeMs)
    const meta = await readJson(join(folder, `${id}.meta.json`))
    infos.push({
      id,
      agentType: typeof meta?.agentType === 'string' ? meta.agentType : 'subagent',
      description: typeof meta?.description === 'string' ? meta.description : '',
      model: typeof meta?.model === 'string' ? meta.model : state.model,
      finished: meta?.finished === true,
      transcript: state,
      modifiedMs: info.mtimeMs,
    })
    transcripts.push({ path, project, sessionId: id, modifiedMs: info.mtimeMs, subagent: true, parent, state })
  }
  return { infos, transcripts }
}

let inflight: Promise<ClaudeData> | undefined
let last: ClaudeData | undefined
const MIN_INTERVAL_MS = 2_000

async function collect(home: string): Promise<ClaudeData> {
  const now = Date.now()
  const projectsDir = join(home, 'projects')
  let projects: string[]
  try { projects = await readdir(projectsDir) } catch (error) {
    return { home, available: false, error: `Claude Code data was not found in ${home} (${(error as NodeJS.ErrnoException).code ?? 'unreadable'}). Is Claude Code installed and used on this machine?`, live: [], transcripts: [], subagents: new Map(), readAt: new Date().toISOString() }
  }
  const transcripts: TranscriptInfo[] = []
  const subagents = new Map<string, SubagentInfo[]>()
  for (const project of projects) {
    const dir = join(projectsDir, project)
    let entries: string[]
    try { entries = await readdir(dir) } catch { continue }
    for (const name of entries.filter((file) => file.endsWith('.jsonl'))) {
      const path = join(dir, name)
      const info = await stat(path).catch(() => undefined)
      if (!info || now - info.mtimeMs > WINDOW_MS) continue
      const sessionId = name.slice(0, -'.jsonl'.length)
      const state = await readTranscript(path, info.size, info.mtimeMs)
      transcripts.push({ path, project, sessionId, modifiedMs: info.mtimeMs, subagent: false, state })
      const children = await subagentsOf(project, join(dir, sessionId), sessionId, now)
      if (children.infos.length) subagents.set(sessionId, children.infos)
      transcripts.push(...children.transcripts)
    }
  }
  transcripts.sort((a, b) => b.modifiedMs - a.modifiedMs)
  return { home, available: true, live: await liveSessions(home), transcripts, subagents, readAt: new Date().toISOString() }
}

/** The current Claude Code data. Concurrent callers share one read; reads are at most every 2 s. */
export function readClaude(home = claudeHome()): Promise<ClaudeData> {
  if (last && last.home === home && Date.now() - Date.parse(last.readAt) < MIN_INTERVAL_MS) return Promise.resolve(last)
  inflight ??= collect(home).then((data) => { last = data; return data }).finally(() => { inflight = undefined })
  return inflight
}
