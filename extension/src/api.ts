// Answers the Ruang UI's `/api/...` requests inside VS Code, from Claude Code's own data.
// The webview sends them over postMessage instead of HTTP; there is no server and no port.
import { API_VERSION } from '../../src/api-version.ts'
import { buildActivity, buildDashboard, buildOffice, buildRuntime, buildUsage } from './claude/snapshots.ts'
import { readClaude } from './claude/store.ts'

export interface ApiResponse { status: number; body: unknown }

const startedAt = new Date().toISOString()
const NOT_YET = 'Not available in Ruang for VS Code yet.'

function unavailable<T>(data: T, message: string) {
  return { availability: 'unavailable' as const, data, error: { code: 'not-available', message } }
}

export async function handleApi(url: string): Promise<ApiResponse> {
  const parsed = new URL(url, 'http://ruang.local')
  const path = parsed.pathname
  const now = new Date().toISOString()
  switch (path) {
    case '/api/health': return { status: 200, body: { ok: true, apiVersion: API_VERSION, startedAt } }
    // No access code or profile lock: the panel only runs inside the user's own editor.
    case '/api/access': return { status: 200, body: { enabled: false, unlocked: true, minLength: 12, rememberDays: 7 } }
    case '/api/profile-lock': return { status: 200, body: { enabled: false, agents: [], unlocked: [], pinLength: 6, unlockMinutes: 15 } }
    case '/api/runtime': return { status: 200, body: buildRuntime(await readClaude()) }
    case '/api/office': return { status: 200, body: buildOffice(await readClaude()) }
    case '/api/dashboard': return { status: 200, body: buildDashboard(await readClaude()) }
    case '/api/activity': return { status: 200, body: buildActivity(await readClaude()) }
    case '/api/usage': return { status: 200, body: buildUsage(await readClaude(), Number(parsed.searchParams.get('days')) || 7) }
    case '/api/tasks': return { status: 200, body: { tasks: unavailable([], 'The Kanban board (Mattermost Boards) comes in the next stage.'), boards: [], fetchedAt: now } }
    case '/api/calendar': return { status: 200, body: { jobs: unavailable([], 'Claude Code has no local scheduled jobs.'), fetchedAt: now } }
    case '/api/channels': return { status: 200, body: { channels: unavailable([], 'Claude Code has no messaging gateway.'), fetchedAt: now } }
    case '/api/knowledge': return { status: 200, body: { skills: unavailable([], NOT_YET), fetchedAt: now } }
    case '/api/command-log': return { status: 200, body: { entries: [], health: { total: 0, failed: 0, averageMs: 0 }, fetchedAt: now } }
    default: return { status: 501, body: { error: NOT_YET } }
  }
}
