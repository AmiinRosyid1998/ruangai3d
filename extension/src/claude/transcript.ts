// Incremental reader of one Claude Code transcript (`~/.claude/projects/<slug>/<session>.jsonl`).
// Transcripts are append-only, so each file is read once and then only its new bytes.
import { open } from 'node:fs/promises'
import { basename } from 'node:path'

export interface DayUsage {
  messages: number
  toolCalls: number
  /** Fresh input: uncached input plus cache writes. */
  inputTokens: number
  outputTokens: number
  /** Input served from the prompt cache; counted in models (as Ruang's per-model counts include cache) but not in the totals. */
  cacheReadTokens: number
  models: Record<string, number>
  tools: Record<string, number>
}

export type LastStep =
  | { kind: 'prompt'; at: string }
  | { kind: 'tool'; tool: string; label: string; at: string }
  | { kind: 'tool-result'; at: string }
  | { kind: 'reply'; at: string; endTurn: boolean }

export interface TranscriptState {
  sessionId?: string
  cwd?: string
  entrypoint?: string
  title?: string
  lastPrompt?: string
  /** The Mattermost card this session was asked to work on (marker added by "Work on this with Claude"). */
  cardId?: string
  model?: string
  firstAt?: string
  lastAt?: string
  last?: LastStep
  /** Usage per local day (YYYY-MM-DD). */
  days: Record<string, DayUsage>
}

interface Cursor { offset: number; size: number; mtimeMs: number; seen: Set<string>; state: TranscriptState }

// Entries whose type is the first key and that carry nothing the office needs. Some are very large.
const SKIPPED = /^\{"type":"(api-request|file-history|data-flow|attachment|mode|permission-mode|session-owner|atis|tools-used|queue-operation)/

const SECRETS: [RegExp, string][] = [
  [/\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abpr]-[A-Za-z0-9-]{10,})/g, '[redacted]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [/\b([A-Za-z_]*(?:api[_-]?key|token|secret|password|passwd|authorization|cookie)[A-Za-z_]*)(["']?\s*[:=]\s*["']?)[^\s"',}]{8,}/gi, '$1$2[redacted]'],
]

export function redact(text: string, max = 80): string {
  const clean = SECRETS.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text.replace(/\s+/g, ' ').trim())
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function fileName(value: unknown): string {
  return typeof value === 'string' && value ? basename(value.replace(/\\/g, '/')) : 'a file'
}

/** What a tool call looks like in a speech bubble. */
export function describeTool(name: string, input: Record<string, unknown> = {}): string {
  const text = (value: unknown) => (typeof value === 'string' ? redact(value, 60) : '')
  switch (name) {
    case 'Bash': case 'PowerShell': return text(input.description) || `Running ${text(input.command) || 'a command'}`
    case 'Read': return `Reading ${fileName(input.file_path)}`
    case 'Edit': case 'MultiEdit': case 'Write': case 'NotebookEdit': return `Editing ${fileName(input.file_path ?? input.notebook_path)}`
    case 'Grep': return `Searching for "${text(input.pattern)}"`
    case 'Glob': return `Looking for ${text(input.pattern)}`
    case 'WebSearch': return `Searching the web: ${text(input.query)}`
    case 'WebFetch': return 'Reading a web page'
    case 'Agent': case 'Task': return `Delegating: ${text(input.description) || 'a subtask'}`
    case 'AskUserQuestion': return 'Asking you a question'
    case 'Skill': return `Using the ${text(input.skill)} skill`
    case 'ToolSearch': return 'Looking up tools'
    case 'TodoWrite': return 'Updating the to-do list'
    default: {
      const mcp = /^mcp__(.+?)__(.+)$/.exec(name)
      if (mcp) return `Using ${mcp[1].replace(/^(claude_ai_|plugin_[^_]+_)/, '').replace(/[-_]/g, ' ')}: ${mcp[2].replace(/_/g, ' ')}`
      return `Using ${name}`
    }
  }
}

function localDay(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'unknown'
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function day(state: TranscriptState, iso: string): DayUsage {
  const key = localDay(iso)
  return (state.days[key] ??= { messages: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, models: {}, tools: {} })
}

type Block = { type?: string; name?: string; input?: Record<string, unknown>; text?: string }
interface Entry {
  type?: string
  isMeta?: boolean
  isSidechain?: boolean
  timestamp?: string
  sessionId?: string
  cwd?: string
  entrypoint?: string
  aiTitle?: string
  lastPrompt?: string
  requestId?: string
  message?: { id?: string; model?: string; stop_reason?: string | null; content?: string | Block[]; usage?: Record<string, number> }
}

/** The marker "Work on this with Claude" puts at the end of its prompt. */
export const CARD_MARKER = 'ruang-card:'

function cardMarker(text: string): string | undefined {
  return /ruang-card:\s*([A-Za-z0-9_-]{1,64})/.exec(text)?.[1]
}

/** Folds one transcript line into the state. Exported for tests. */
export function applyLine(state: TranscriptState, seen: Set<string>, line: string): void {
  if (!line || SKIPPED.test(line)) return
  let entry: Entry
  try { entry = JSON.parse(line) as Entry } catch { return }
  if (entry.type === 'ai-title' && entry.aiTitle) { state.title = redact(entry.aiTitle, 80); return }
  if (entry.type === 'last-prompt' && entry.lastPrompt) { state.lastPrompt = redact(entry.lastPrompt, 120); return }
  if (entry.type !== 'user' && entry.type !== 'assistant') return
  if (entry.isMeta) return
  const at = entry.timestamp ?? new Date(0).toISOString()
  state.sessionId ??= entry.sessionId
  state.cwd ??= entry.cwd
  state.entrypoint ??= entry.entrypoint
  state.firstAt ??= at
  state.lastAt = at
  const content = entry.message?.content
  if (entry.type === 'user') {
    if (typeof content === 'string') {
      // Local slash commands and their output are stored as user text in angle-bracket tags.
      if (content.startsWith('<')) return
      state.last = { kind: 'prompt', at }
      state.lastPrompt = redact(content, 120)
      state.cardId = cardMarker(content) ?? state.cardId
      day(state, at).messages += 1
    } else if (Array.isArray(content) && content.some((block) => block.type === 'tool_result')) {
      state.last = { kind: 'tool-result', at }
    } else if (Array.isArray(content) && content.some((block) => block.type === 'text')) {
      const text = content.find((block) => block.type === 'text')?.text ?? ''
      if (text.startsWith('<')) return
      state.last = { kind: 'prompt', at }
      state.lastPrompt = redact(text, 120)
      state.cardId = cardMarker(text) ?? state.cardId
      day(state, at).messages += 1
    }
    return
  }
  const message = entry.message
  if (!message) return
  if (message.model && message.model !== '<synthetic>') state.model = message.model
  const blocks = Array.isArray(content) ? content : []
  const tool = [...blocks].reverse().find((block) => block.type === 'tool_use')
  if (tool?.name) state.last = { kind: 'tool', tool: tool.name, label: describeTool(tool.name, tool.input), at }
  else if (blocks.length) state.last = { kind: 'reply', at, endTurn: message.stop_reason === 'end_turn' }
  // One API message is written as several lines (one per content block) that repeat its usage.
  const key = `${message.id ?? ''}:${entry.requestId ?? ''}`
  const usage = day(state, at)
  for (const block of blocks) if (block.type === 'tool_use' && block.name) { usage.toolCalls += 1; usage.tools[block.name] = (usage.tools[block.name] ?? 0) + 1 }
  if (!message.usage || message.model === '<synthetic>' || seen.has(key)) return
  seen.add(key)
  const input = (message.usage.input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0)
  const cached = message.usage.cache_read_input_tokens ?? 0
  const output = message.usage.output_tokens ?? 0
  usage.messages += 1
  usage.inputTokens += input
  usage.outputTokens += output
  usage.cacheReadTokens += cached
  if (message.model) usage.models[message.model] = (usage.models[message.model] ?? 0) + input + cached + output
}

const cursors = new Map<string, Cursor>()
const CHUNK = 1 << 20

/** Reads what was appended to `path` since the last call and returns its folded state. */
export async function readTranscript(path: string, size: number, mtimeMs: number): Promise<TranscriptState> {
  let cursor = cursors.get(path)
  // A file that shrank was rewritten: start over.
  if (!cursor || size < cursor.offset) {
    cursor = { offset: 0, size: 0, mtimeMs: 0, seen: new Set(), state: { days: {} } }
    cursors.set(path, cursor)
  }
  if (cursor.size === size && cursor.mtimeMs === mtimeMs) return cursor.state
  const handle = await open(path, 'r')
  try {
    // Split on newline bytes, never inside a UTF-8 sequence; an unfinished last line waits for the next read.
    let leftover = Buffer.alloc(0)
    let position = cursor.offset
    const buffer = Buffer.alloc(CHUNK)
    while (position < size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(CHUNK, size - position), position)
      if (bytesRead === 0) break
      position += bytesRead
      const data = Buffer.concat([leftover, buffer.subarray(0, bytesRead)])
      const end = data.lastIndexOf(0x0a)
      if (end < 0) { leftover = data; continue }
      for (const line of data.toString('utf8', 0, end).split('\n')) applyLine(cursor.state, cursor.seen, line.trimEnd())
      leftover = Buffer.from(data.subarray(end + 1))
    }
    cursor.offset = position - leftover.length
    cursor.size = size
    cursor.mtimeMs = mtimeMs
  } finally {
    await handle.close()
  }
  return cursor.state
}
