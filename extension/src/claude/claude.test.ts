import { mkdtemp, mkdir, writeFile, appendFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyLine, describeTool, readTranscript, redact, type TranscriptState } from './transcript.ts'
import { buildOffice, buildUsage, sessionState, YOUR_TURN_MS } from './snapshots.ts'
import type { ClaudeData, LiveSession } from './store.ts'

const T = '2026-12-08T10:00:00.000Z'
const assistant = (id: string, content: unknown[], usage = { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 20 }, stop = 'tool_use') =>
  JSON.stringify({ parentUuid: 'p', type: 'assistant', timestamp: T, sessionId: 's1', cwd: 'C:\\work\\shop', entrypoint: 'claude-vscode', requestId: `r-${id}`, message: { id, model: 'claude-opus-5-5', stop_reason: stop, content, usage } })
const prompt = (text: string) => JSON.stringify({ parentUuid: null, type: 'user', timestamp: T, sessionId: 's1', cwd: 'C:\\work\\shop', message: { role: 'user', content: text } })

function fold(lines: string[]): TranscriptState {
  const state: TranscriptState = { days: {} }
  const seen = new Set<string>()
  for (const line of lines) applyLine(state, seen, line)
  return state
}

describe('transcript', () => {
  it('folds prompts, tool calls and usage, counting a repeated message once', () => {
    const state = fold([
      prompt('Fix the login bug'),
      assistant('m1', [{ type: 'thinking', thinking: '' }]),
      assistant('m1', [{ type: 'tool_use', name: 'Edit', input: { file_path: 'C:\\work\\shop\\src\\login.ts' } }]),
      JSON.stringify({ type: 'ai-title', aiTitle: 'Fix login timeout', sessionId: 's1' }),
    ])
    expect(state.title).toBe('Fix login timeout')
    expect(state.lastPrompt).toBe('Fix the login bug')
    expect(state.cwd).toBe('C:\\work\\shop')
    expect(state.last).toMatchObject({ kind: 'tool', tool: 'Edit', label: 'Editing login.ts' })
    const [day] = Object.values(state.days)
    expect(day).toMatchObject({ messages: 2, toolCalls: 1, inputTokens: 15, outputTokens: 20, cacheReadTokens: 100 })
    expect(day.models['claude-opus-5-5']).toBe(135)
  })

  it('ignores meta lines, slash-command echoes and large request blobs', () => {
    const state = fold([
      JSON.stringify({ type: 'api-request-blob', message: { content: [{ type: 'text', text: 'x'.repeat(50) }] } }),
      JSON.stringify({ parentUuid: null, type: 'user', isMeta: true, timestamp: T, message: { content: 'caveat' } }),
      prompt('<command-name>/clear</command-name>'),
      'not json',
    ])
    expect(state.last).toBeUndefined()
    expect(state.days).toEqual({})
  })

  it('reads only what was appended, across a line split between reads', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ruang-'))
    const file = join(dir, 's1.jsonl')
    const second = prompt('Then add tests — ✓ ünïcode')
    await writeFile(file, `${prompt('First')}\n${second.slice(0, 20)}`)
    let info = await stat(file)
    expect((await readTranscript(file, info.size, info.mtimeMs)).lastPrompt).toBe('First')
    await appendFile(file, `${second.slice(20)}\n`)
    info = await stat(file)
    const state = await readTranscript(file, info.size, info.mtimeMs + 1)
    expect(state.lastPrompt).toBe('Then add tests — ✓ ünïcode')
    expect(Object.values(state.days)[0].messages).toBe(2)
  })

  it('describes tools without leaking secrets', () => {
    expect(describeTool('Bash', { command: 'npm test', description: 'Run the tests' })).toBe('Run the tests')
    expect(describeTool('Bash', { command: 'curl -H "Authorization: Bearer abcdefghijklmnop" x' })).not.toContain('abcdefghijklmnop')
    expect(describeTool('mcp__claude-in-chrome__navigate', {})).toBe('Using claude in chrome: navigate')
    expect(redact('API_KEY=supersecretvalue123')).toBe('API_KEY=[redacted]')
  })
})

const live = (status: string, sessionId = 's1'): LiveSession => ({ pid: 1, sessionId, cwd: 'C:\\work\\shop', name: 'shop-1', status, entrypoint: 'claude-vscode', statusUpdatedAt: 0 })

describe('office state', () => {
  const now = Date.parse(T) + 60_000
  const busyEditing = fold([prompt('Go'), assistant('m1', [{ type: 'tool_use', name: 'Read', input: { file_path: '/a/b.ts' } }])])
  const finished = fold([prompt('Go'), assistant('m2', [{ type: 'text', text: 'Done.' }], undefined, 'end_turn')])

  it('maps busy sessions to work at the desk, with the current tool', () => {
    expect(sessionState(live('busy'), busyEditing, 0, now)).toEqual({ state: 'Working', activity: 'Reading b.ts' })
    expect(sessionState(live('busy'), busyEditing, 2, now)).toEqual({ state: 'Collaborating', activity: 'Leading 2 subagents' })
  })

  it('keeps a just-finished session at the desk, then sends it on a break', () => {
    expect(sessionState(live('idle'), finished, 0, now).state).toBe('Reviewing')
    expect(sessionState(live('idle'), finished, 0, now + YOUR_TURN_MS).state).toBe('Idle')
  })

  it('adds a station per running subagent and counts the crew', () => {
    const data: ClaudeData = {
      home: '', available: true, readAt: T,
      live: [live('busy')],
      transcripts: [{ path: '', project: 'C--work-shop', sessionId: 's1', modifiedMs: now, subagent: false, state: busyEditing }],
      subagents: new Map([['s1', [
        { id: 'agent-a', agentType: 'Explore', description: 'Find the auth code', finished: false, modifiedMs: now },
        { id: 'agent-b', agentType: 'Plan', description: 'Old', finished: true, modifiedMs: now },
      ]]]),
    }
    const office = buildOffice(data, now)
    expect(office.stations.map((station) => [station.name, station.state])).toEqual([['shop-1', 'Collaborating'], ['Explore', 'Collaborating']])
    expect(office.summary).toMatchObject({ declared: 2, active: 2, idle: 0 })
  })
})

describe('usage', () => {
  it('groups by project and source, and keeps cache reads out of the totals', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ruang-'))
    await mkdir(join(dir, 'p'), { recursive: true })
    const state = fold([prompt('Go'), assistant('m1', [{ type: 'tool_use', name: 'Bash', input: {} }])])
    const data: ClaudeData = { home: dir, available: true, readAt: T, live: [], subagents: new Map(), transcripts: [{ path: '', project: 'C--work-shop', sessionId: 's1', modifiedMs: Date.parse(T), subagent: false, state }] }
    const usage = buildUsage(data, 7, Date.parse(T))
    expect(usage.totals).toMatchObject({ sessions: 1, inputTokens: 15, outputTokens: 20, totalTokens: 35, toolCalls: 1 })
    expect(usage.agents[0]).toMatchObject({ agent: 'shop' })
    expect(usage.sources).toEqual([{ source: 'VS Code', sessions: 1, tokens: 135 }])
    expect(usage.tools).toEqual([{ tool: 'Bash', calls: 1 }])
  })
})

describe('card link', () => {
  it('links a session to the Mattermost card named in its prompt and shows the card on its station', async () => {
    const { cardPrompt } = await import('../api.ts')
    const text = cardPrompt({ id: 'c1', title: 'Fix login timeout', body: 'Status: In Progress', workspace: '🚀 Sprint' })
    expect(text).toBe('Please work on this task from Mattermost Boards (🚀 Sprint):\n\n# Fix login timeout\n\nStatus: In Progress\n\n(ruang-card: c1)')
    const state = fold([prompt(text), prompt('Also add a test')])
    expect(state.cardId).toBe('c1')
    const data: ClaudeData = { home: '', available: true, readAt: T, live: [live('busy')], subagents: new Map(), transcripts: [{ path: '', project: 'p', sessionId: 's1', modifiedMs: 0, subagent: false, state }] }
    expect(buildOffice(data, Date.parse(T), new Map([['c1', 'Fix login timeout']])).stations[0].currentTask).toBe('📋 Fix login timeout')
  })
})
