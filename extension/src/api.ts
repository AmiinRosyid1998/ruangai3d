// Answers the Ruang UI's `/api/...` requests inside VS Code, from Claude Code's own data
// and (when connected) Mattermost Boards. The webview sends them over postMessage; there is no server.
import { API_VERSION } from '../../src/api-version.ts'
import type { TaskBoardSnapshot, TaskDetailSnapshot } from '../../src/types.ts'
import { buildActivity, buildDashboard, buildOffice, buildRuntime, buildUsage } from './claude/snapshots.ts'
import { readClaude, type ClaudeData } from './claude/store.ts'
import { CARD_MARKER } from './claude/transcript.ts'
import { MattermostError, readBoards, readCard, type MattermostConfig } from './mattermost/boards.ts'

export interface ApiResponse { status: number; body: unknown }

/** What the API needs from VS Code: the Mattermost connection, when there is one. */
export interface ApiHost {
  mattermost(): Promise<MattermostConfig | undefined>
  /** Board ids or titles to show; empty shows every board. */
  boards(): string[]
}

const startedAt = new Date().toISOString()
const NOT_YET = 'Not available in Ruang for VS Code yet.'
export const NOT_CONNECTED = 'Mattermost Boards is not connected. Choose "Connect Mattermost Boards" (or run "Ruang: Connect Mattermost Boards").'
const TASKS_TTL_MS = 20_000

function unavailable<T>(data: T, message: string, code = 'not-available') {
  return { availability: 'unavailable' as const, data, error: { code, message } }
}

let tasksCache: { key: string; expires: number; value: Promise<TaskBoardSnapshot> } | undefined

export function clearTaskCache(): void { tasksCache = undefined }

async function collectTasks(config: MattermostConfig | undefined, boards: string[]): Promise<TaskBoardSnapshot> {
  const fetchedAt = new Date().toISOString()
  if (!config) return { tasks: unavailable([], NOT_CONNECTED, 'not-connected'), boards: [], fetchedAt }
  try {
    const data = await readBoards(config, boards)
    return { tasks: { availability: 'available', data: data.tasks }, boards: data.boards, ...(data.failed.length ? { failedBoards: data.failed } : {}), fetchedAt }
  } catch (error) {
    return { tasks: unavailable([], error instanceof MattermostError ? error.message : 'Mattermost Boards could not be read.', 'mattermost'), boards: [], fetchedAt }
  }
}

async function tasks(host: ApiHost, fresh: boolean): Promise<TaskBoardSnapshot> {
  const config = await host.mattermost()
  const key = JSON.stringify([config?.url, config?.token.length, host.boards()])
  if (fresh || !tasksCache || tasksCache.key !== key || tasksCache.expires < Date.now()) {
    tasksCache = { key, expires: Date.now() + TASKS_TTL_MS, value: collectTasks(config, host.boards()) }
  }
  return tasksCache.value
}

/** Card id → title, for the cards on the current board snapshot. */
async function cardTitles(host: ApiHost): Promise<Map<string, string>> {
  const board = await tasks(host, false)
  return new Map(board.tasks.data.filter((task) => task.id).map((task) => [task.id!, task.title]))
}

/** Marks the cards an open Claude Code session is working on. */
function withSessions(board: TaskBoardSnapshot, claude: ClaudeData): TaskBoardSnapshot {
  const working = new Map<string, string>()
  for (const live of claude.live) {
    const cardId = claude.transcripts.find((item) => !item.subagent && item.sessionId === live.sessionId)?.state.cardId
    if (cardId) working.set(cardId, live.name)
  }
  if (!working.size) return board
  return { ...board, tasks: { ...board.tasks, data: board.tasks.data.map((task) => task.id && working.has(task.id) ? { ...task, title: `🤖 ${task.title} · ${working.get(task.id)}` } : task) } }
}

/** The prompt "Work on this with Claude" copies: the card, then a marker that links the session to it. */
export function cardPrompt(card: { title: string; body?: string; workspace?: string; id: string }): string {
  return [`Please work on this task from Mattermost Boards${card.workspace ? ` (${card.workspace})` : ''}:`, '', `# ${card.title}`, ...(card.body ? ['', card.body] : []), '', `(${CARD_MARKER} ${card.id})`].join('\n')
}

/** The card's detail, for the prompt; undefined when it cannot be read. */
export async function cardForPrompt(host: ApiHost, id: string) {
  const config = await host.mattermost()
  if (!config) return undefined
  await tasks(host, false)
  return (await readCard(config, id).catch(() => null)) ?? undefined
}

async function taskDetail(host: ApiHost, id: string): Promise<ApiResponse> {
  const fetchedAt = new Date().toISOString()
  const config = await host.mattermost()
  if (!config) return { status: 200, body: { task: unavailable(null, NOT_CONNECTED, 'not-connected'), fetchedAt } satisfies TaskDetailSnapshot }
  // A card can be opened only once it is on the board snapshot.
  await tasks(host, false)
  try {
    const detail = await readCard(config, id)
    if (!detail) return { status: 404, body: { error: 'Unknown task.' } }
    return { status: 200, body: { task: { availability: 'available', data: detail }, fetchedAt } satisfies TaskDetailSnapshot }
  } catch (error) {
    return { status: 200, body: { task: unavailable(null, error instanceof MattermostError ? error.message : 'The card could not be read.', 'mattermost'), fetchedAt } satisfies TaskDetailSnapshot }
  }
}

export async function handleApi(url: string, host: ApiHost): Promise<ApiResponse> {
  const parsed = new URL(url, 'http://ruang.local')
  const path = parsed.pathname
  const fresh = parsed.searchParams.get('fresh') === '1'
  const now = new Date().toISOString()
  const card = /^\/api\/tasks\/([^/]+)$/.exec(path)
  if (card) return taskDetail(host, decodeURIComponent(card[1]))
  switch (path) {
    case '/api/health': return { status: 200, body: { ok: true, apiVersion: API_VERSION, startedAt } }
    // No access code or profile lock: the panel only runs inside the user's own editor.
    case '/api/access': return { status: 200, body: { enabled: false, unlocked: true, minLength: 12, rememberDays: 7 } }
    case '/api/profile-lock': return { status: 200, body: { enabled: false, agents: [], unlocked: [], pinLength: 6, unlockMinutes: 15 } }
    case '/api/runtime': return { status: 200, body: buildRuntime(await readClaude()) }
    case '/api/office': return { status: 200, body: buildOffice(await readClaude(), Date.now(), await cardTitles(host)) }
    case '/api/dashboard': {
      const dashboard = buildDashboard(await readClaude(), Date.now(), await cardTitles(host))
      const board = await tasks(host, false)
      const list = board.tasks.data
      const byStatus = list.reduce<Record<string, number>>((counts, task) => ({ ...counts, [task.status]: (counts[task.status] ?? 0) + 1 }), {})
      return { status: 200, body: { ...dashboard, tasks: { availability: board.tasks.availability, total: list.length, byStatus, assigned: list.filter((task) => task.assignee).length } } }
    }
    case '/api/activity': return { status: 200, body: buildActivity(await readClaude()) }
    case '/api/usage': return { status: 200, body: buildUsage(await readClaude(), Number(parsed.searchParams.get('days')) || 7) }
    case '/api/tasks': return { status: 200, body: withSessions(await tasks(host, fresh), await readClaude()) }
    case '/api/calendar': return { status: 200, body: { jobs: unavailable([], 'Claude Code has no local scheduled jobs.'), fetchedAt: now } }
    case '/api/channels': return { status: 200, body: { channels: unavailable([], 'Claude Code has no messaging gateway.'), fetchedAt: now } }
    case '/api/knowledge': return { status: 200, body: { skills: unavailable([], NOT_YET), fetchedAt: now } }
    case '/api/command-log': return { status: 200, body: { entries: [], health: { total: 0, failed: 0, averageMs: 0 }, fetchedAt: now } }
    default: return { status: 501, body: { error: NOT_YET } }
  }
}
