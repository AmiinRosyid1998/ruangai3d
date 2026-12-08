// Turns Claude Code data into the snapshots the Ruang UI already renders (src/types.ts).
import { basename } from 'node:path'
import type { ActivitySnapshot, AgentUsage, DashboardSnapshot, OfficeSnapshot, OfficeState, OfficeStation, OfficeSummary, RuntimeSnapshot, Session, UsageInsights, UsageSnapshot } from '../../../src/types.ts'
import type { ClaudeData, LiveSession, SubagentInfo, TranscriptInfo } from './store.ts'
import type { DayUsage, TranscriptState } from './transcript.ts'

/** A finished turn stays at the desk as "your turn" this long before the agent goes on a break. */
export const YOUR_TURN_MS = 5 * 60 * 1000
/** A subagent whose transcript has not moved for this long is not shown, even if never marked finished. */
export const SUBAGENT_STALE_MS = 10 * 60 * 1000

export function sourceLabel(entrypoint: string | undefined): string {
  if (!entrypoint) return 'Claude Code'
  if (entrypoint === 'cli') return 'Terminal'
  if (entrypoint.includes('vscode')) return 'VS Code'
  if (entrypoint.includes('desktop')) return 'Desktop app'
  if (entrypoint.startsWith('sdk')) return 'Agent SDK'
  return entrypoint
}

function projectName(info: Pick<TranscriptInfo, 'project' | 'state'>): string {
  return info.state.cwd ? basename(info.state.cwd.replace(/\\/g, '/')) : info.project
}

function roomFor(state: OfficeState, index: number): Pick<OfficeStation, 'room' | 'roomPosition'> {
  if (state === 'Idle') return { room: 'Lounge', roomPosition: `lounge-seat-${index + 1}` }
  if (state === 'Reviewing') return { room: 'Workspace', roomPosition: 'review-desk' }
  if (state === 'Collaborating') return { room: 'Workspace', roomPosition: 'meeting-area' }
  if (state === 'Working') return { room: 'Workspace', roomPosition: 'assigned-desk' }
  return { room: 'Workspace', roomPosition: 'neutral-presence' }
}

function ago(at: string | number | undefined, now: number): string {
  const time = typeof at === 'number' ? at : at ? Date.parse(at) : NaN
  if (!Number.isFinite(time)) return 'unknown'
  const seconds = Math.max(0, Math.round((now - time) / 1000))
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`
  return `${Math.round(seconds / 3600)} h ago`
}

export function runningSubagents(subagents: SubagentInfo[] | undefined, now: number): SubagentInfo[] {
  return (subagents ?? []).filter((agent) => !agent.finished && now - agent.modifiedMs < SUBAGENT_STALE_MS)
}

/** State and speech bubble of one live session. */
export function sessionState(live: LiveSession, transcript: TranscriptState | undefined, helpers: number, now: number): { state: OfficeState; activity: string } {
  const last = transcript?.last
  if (live.status === 'busy') {
    if (helpers > 0) return { state: 'Collaborating', activity: `Leading ${helpers} subagent${helpers === 1 ? '' : 's'}` }
    if (last?.kind === 'tool') return { state: 'Working', activity: last.label }
    if (last?.kind === 'tool-result') return { state: 'Working', activity: 'Thinking it through' }
    if (last?.kind === 'prompt') return { state: 'Working', activity: 'Reading your prompt' }
    if (last?.kind === 'reply') return { state: 'Working', activity: 'Writing a reply' }
    return { state: 'Working', activity: 'Working' }
  }
  if (live.status === 'idle') {
    const finishedAt = last ? Date.parse(last.at) : NaN
    if (last?.kind === 'reply' && now - finishedAt < YOUR_TURN_MS) return { state: 'Reviewing', activity: 'Done · your turn' }
    return { state: 'Idle', activity: 'On a break · waiting for your next prompt' }
  }
  return { state: 'Reviewing', activity: `Needs you (${live.status})` }
}

function summarize(stations: OfficeStation[]): OfficeSummary {
  return {
    declared: stations.length,
    active: stations.filter((station) => ['Working', 'Reviewing', 'Collaborating'].includes(station.state)).length,
    idle: stations.filter((station) => station.state === 'Idle').length,
    offline: 0,
    unknown: stations.filter((station) => station.state === 'Unknown').length,
    gatewaysReachable: 0,
    gatewaysDeclared: 0,
  }
}

function transcriptOf(data: ClaudeData, sessionId: string): TranscriptInfo | undefined {
  return data.transcripts.find((item) => !item.subagent && item.sessionId === sessionId)
}

/** One station per open Claude Code session, plus one per subagent it is running. */
export function buildOffice(data: ClaudeData, now = Date.now(), cards: ReadonlyMap<string, string> = new Map()): OfficeSnapshot {
  const stations: OfficeStation[] = []
  for (const live of data.live) {
    const transcript = transcriptOf(data, live.sessionId)?.state
    const helpers = runningSubagents(data.subagents.get(live.sessionId), now)
    const { state, activity } = sessionState(live, transcript, helpers.length, now)
    const card = transcript?.cardId ? cards.get(transcript.cardId) : undefined
    const index = stations.length
    stations.push({
      id: live.sessionId,
      name: live.name,
      role: `Claude Code · ${sourceLabel(live.entrypoint)}${transcript?.model ? ` · ${transcript.model}` : ''}`,
      ...roomFor(state, index),
      seat: index + 1,
      state,
      currentTask: card ? `📋 ${card}` : transcript?.title ?? transcript?.lastPrompt ?? 'No prompt yet',
      recentActivity: transcript?.last ? `Last step ${ago(transcript.last.at, now)}` : 'No activity yet',
      activity,
      provenance: `Claude Code session status "${live.status}" (~/.claude/sessions); last transcript step: ${transcript?.last?.kind ?? 'none'}`,
      freshness: `Read ${data.readAt}`,
    })
    for (const helper of helpers) {
      const helperIndex = stations.length
      const last = helper.transcript?.last
      stations.push({
        id: `${live.sessionId}:${helper.id}`,
        name: helper.agentType,
        role: `Subagent of ${live.name}${helper.model ? ` · ${helper.model}` : ''}`,
        ...roomFor('Collaborating', helperIndex),
        seat: helperIndex + 1,
        state: 'Collaborating',
        currentTask: helper.description || 'Subtask',
        recentActivity: last ? `Last step ${ago(last.at, now)}` : 'Starting',
        activity: last?.kind === 'tool' ? last.label : helper.description || 'Working on a subtask',
        provenance: `Subagent transcript (${helper.id}), not marked finished`,
        freshness: `Read ${data.readAt}`,
      })
    }
  }
  return { stations, summary: summarize(stations), fetchedAt: data.readAt }
}

export function buildRuntime(data: ClaudeData): RuntimeSnapshot {
  return {
    profiles: data.available
      ? { availability: 'available', data: data.live.map((live) => ({ name: live.name, model: transcriptOf(data, live.sessionId)?.state.model ?? 'Unknown', gateway: 'Unknown' as const })) }
      : { availability: 'unavailable', data: [], error: { code: 'claude-not-found', message: data.error ?? 'Claude Code data not found.' } },
    openCode: { availability: 'unavailable', data: 'Not used' },
    fetchedAt: data.readAt,
  }
}

export function buildActivity(data: ClaudeData, limit = 20): ActivitySnapshot {
  if (!data.available) return { sessions: { availability: 'unavailable', data: [], error: { code: 'claude-not-found', message: data.error ?? '' } }, fetchedAt: data.readAt }
  const live = new Set(data.live.map((session) => session.sessionId))
  const sessions: Session[] = data.transcripts.filter((item) => !item.subagent && item.state.lastAt).slice(0, limit).map((item) => ({
    title: item.state.title ?? item.state.lastPrompt ?? 'Untitled session',
    preview: item.state.lastPrompt ?? '',
    lastActive: new Date(item.modifiedMs).toISOString(),
    id: item.sessionId,
    workspace: projectName(item),
    source: sourceLabel(item.state.entrypoint),
    active: live.has(item.sessionId),
  }))
  return { sessions: { availability: 'available', data: sessions }, fetchedAt: data.readAt }
}

function windowDays(days: number, now: number): Set<string> {
  const keys = new Set<string>()
  for (let offset = 0; offset < days; offset += 1) {
    const date = new Date(now - offset * 24 * 60 * 60 * 1000)
    keys.add(`${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`)
  }
  return keys
}

type Totals = Omit<DayUsage, 'models' | 'tools' | 'cacheReadTokens'> & { models: Map<string, { sessions: Set<string>; tokens: number }>; tools: Map<string, number>; sources: Map<string, { sessions: Set<string>; tokens: number }>; sessions: Set<string>; top?: { tokens: number; date: string } }

function emptyTotals(): Totals {
  return { messages: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, models: new Map(), tools: new Map(), sources: new Map(), sessions: new Set() }
}

function add(totals: Totals, item: TranscriptInfo, keys: Set<string>, mainEntrypoint: string | undefined): void {
  let sessionTokens = 0
  const source = item.subagent ? 'Subagents' : sourceLabel(item.state.entrypoint ?? mainEntrypoint)
  for (const [key, usage] of Object.entries(item.state.days)) {
    if (!keys.has(key)) continue
    const tokens = usage.inputTokens + usage.outputTokens
    // Per-source counts include cache reads, like per-model counts.
    const withCache = tokens + usage.cacheReadTokens
    if (usage.messages === 0 && usage.toolCalls === 0) continue
    totals.sessions.add(item.sessionId)
    totals.messages += usage.messages
    totals.toolCalls += usage.toolCalls
    totals.inputTokens += usage.inputTokens
    totals.outputTokens += usage.outputTokens
    sessionTokens += tokens
    for (const [model, modelTokens] of Object.entries(usage.models)) {
      const entry = totals.models.get(model) ?? { sessions: new Set<string>(), tokens: 0 }
      entry.sessions.add(item.sessionId)
      entry.tokens += modelTokens
      totals.models.set(model, entry)
    }
    for (const [tool, calls] of Object.entries(usage.tools)) totals.tools.set(tool, (totals.tools.get(tool) ?? 0) + calls)
    const sourceEntry = totals.sources.get(source) ?? { sessions: new Set<string>(), tokens: 0 }
    sourceEntry.sessions.add(item.sessionId)
    sourceEntry.tokens += withCache
    totals.sources.set(source, sourceEntry)
  }
  if (sessionTokens > 0 && sessionTokens > (totals.top?.tokens ?? 0)) totals.top = { tokens: sessionTokens, date: item.state.lastAt ?? new Date(item.modifiedMs).toISOString() }
}

function insights(totals: Totals, days: number): UsageInsights {
  return {
    days,
    sessions: totals.sessions.size,
    messages: totals.messages,
    toolCalls: totals.toolCalls,
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    totalTokens: totals.inputTokens + totals.outputTokens,
    models: [...totals.models].map(([model, entry]) => ({ model, sessions: entry.sessions.size, tokens: entry.tokens })).sort((a, b) => b.tokens - a.tokens),
    tools: [...totals.tools].map(([tool, calls]) => ({ tool, calls })).sort((a, b) => b.calls - a.calls).slice(0, 12),
    sources: [...totals.sources].map(([source, entry]) => ({ source, sessions: entry.sessions.size, tokens: entry.tokens })).sort((a, b) => b.tokens - a.tokens),
    ...(totals.top ? { topSession: totals.top } : {}),
  }
}

/** Token usage per project ("agent") over the last 1, 7 or 30 days. Totals count fresh tokens; per-model and per-source counts also include cache reads. */
export function buildUsage(data: ClaudeData, requestedDays: number, now = Date.now()): UsageSnapshot {
  const days = [1, 7, 30].includes(requestedDays) ? requestedDays : 7
  const keys = windowDays(days, now)
  const perProject = new Map<string, Totals>()
  const all = emptyTotals()
  const entrypoints = new Map(data.transcripts.filter((item) => !item.subagent).map((item) => [item.sessionId, item.state.entrypoint]))
  for (const item of data.transcripts) {
    const name = projectName(item)
    const totals = perProject.get(name) ?? emptyTotals()
    perProject.set(name, totals)
    const entrypoint = item.parent ? entrypoints.get(item.parent) : undefined
    add(totals, item, keys, entrypoint)
    add(all, item, keys, entrypoint)
  }
  const agents: AgentUsage[] = [...perProject].filter(([, totals]) => totals.sessions.size > 0)
    .map(([agent, totals]) => ({ agent, availability: 'available' as const, usage: insights(totals, days) }))
    .sort((a, b) => (b.usage?.totalTokens ?? 0) - (a.usage?.totalTokens ?? 0))
  const total = insights(all, days)
  return {
    days,
    agents: data.available ? agents : [],
    totals: { sessions: total.sessions, messages: total.messages, toolCalls: total.toolCalls, inputTokens: total.inputTokens, outputTokens: total.outputTokens, totalTokens: total.totalTokens },
    models: total.models,
    sources: total.sources,
    tools: total.tools,
    fetchedAt: data.readAt,
  }
}

export function buildDashboard(data: ClaudeData, now = Date.now(), cards: ReadonlyMap<string, string> = new Map()): DashboardSnapshot {
  const office = buildOffice(data, now, cards)
  const activity = buildActivity(data)
  return {
    runtime: buildRuntime(data),
    tasks: { availability: 'unavailable', total: 0, byStatus: {}, assigned: 0 },
    calendar: { availability: 'unavailable', total: 0, active: 0, paused: 0 },
    activity: { availability: activity.sessions.availability, total: activity.sessions.data.length, ...(activity.sessions.data[0] ? { latest: activity.sessions.data[0] } : {}) },
    knowledge: { availability: 'unavailable', total: 0, byCategory: {} },
    channels: { availability: 'unavailable', total: 0, connected: 0 },
    office: office.summary,
    commands: { total: 0, failed: 0, averageMs: 0 },
    fetchedAt: data.readAt,
  }
}
