// Read-only client for Mattermost Boards (the Focalboard plugin) with a personal access token.
// Only GET requests are made; nothing on the Mattermost server is changed.
import type { KanbanBoard, Task, TaskDetail } from '../../../src/types.ts'

export interface MattermostConfig { url: string; token: string }

export class MattermostError extends Error {
  constructor(message: string, readonly status?: number) { super(message) }
}

type Fetch = typeof fetch
const API = '/plugins/focalboard/api/v2'

interface PropertyOption { id: string; value: string }
interface PropertyTemplate { id: string; name: string; type: string; options?: PropertyOption[] }
interface Board { id: string; teamId: string; title: string; icon?: string; isTemplate?: boolean; cardProperties?: PropertyTemplate[] }
type Properties = Record<string, string | string[] | undefined>
interface Card { id: string; boardId: string; title: string; icon?: string; isTemplate?: boolean; properties: Properties; contentOrder: (string | string[])[]; createdBy?: string; createAt?: number; updateAt?: number; deleteAt?: number }
interface Block { id: string; parentId?: string; boardId?: string; type: string; title: string; createdBy?: string; createAt?: number; deleteAt?: number; fields?: { properties?: Properties; contentOrder?: (string | string[])[]; icon?: string; isTemplate?: boolean; value?: boolean } }

export interface BoardsData {
  boards: KanbanBoard[]
  tasks: Task[]
  /** Boards that could not be read while others could. */
  failed: string[]
  me: string
}

/** Maps a board's status option to a Ruang column, so colours and crew states line up. */
export function normalizeStatus(value: string | undefined): string {
  const text = (value ?? '').trim().toLowerCase()
  if (!text) return 'todo'
  if (/archiv/.test(text)) return 'archived'
  if (/block|stuck|hold/.test(text)) return 'blocked'
  if (/review|qa|test|verif/.test(text)) return 'review'
  if (/progress|doing|working|ongoing|started$|running/.test(text) && !/not started/.test(text)) return 'running'
  if (/done|complete|closed|finish|resolved|shipped/.test(text)) return 'done'
  if (/ready/.test(text)) return 'ready'
  if (/not started|to ?do|backlog|open|new|plan/.test(text)) return 'todo'
  return text
}

function client(config: MattermostConfig, request: Fetch) {
  const base = config.url.trim().replace(/\/+$/, '')
  return async function get<T>(path: string): Promise<T> {
    let response: Response
    try {
      response = await request(`${base}${path}`, { headers: { Authorization: `Bearer ${config.token}`, 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' } })
    } catch (error) {
      throw new MattermostError(`Mattermost could not be reached at ${base} (${(error as Error).message}).`)
    }
    if (response.status === 401) throw new MattermostError('Mattermost refused the token (HTTP 401). Create a new personal access token and connect again.', 401)
    if (response.status === 403) throw new MattermostError('Mattermost denied access (HTTP 403). Personal access tokens may be turned off for your account.', 403)
    if (!response.ok) throw new MattermostError(`Mattermost answered HTTP ${response.status} for ${path.split('?')[0]}.`, response.status)
    return await response.json() as T
  }
}

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function optionValue(template: PropertyTemplate | undefined, properties: Properties): string | undefined {
  if (!template) return undefined
  const id = single(properties[template.id])
  return template.options?.find((option) => option.id === id)?.value
}

/** The status property: one named Status, else the board's first single-select. */
function statusTemplate(board: Board): PropertyTemplate | undefined {
  const selects = (board.cardProperties ?? []).filter((template) => template.type === 'select')
  return selects.find((template) => /status|state|stage/i.test(template.name)) ?? selects[0]
}

function cardFromBlock(block: Block): Card {
  return { id: block.id, boardId: block.boardId ?? block.parentId ?? '', title: block.title, icon: block.fields?.icon, isTemplate: block.fields?.isTemplate, properties: block.fields?.properties ?? {}, contentOrder: block.fields?.contentOrder ?? [], createdBy: block.createdBy, createAt: block.createAt, deleteAt: block.deleteAt }
}

const userCache = new Map<string, string>()

async function cardsOf(get: ReturnType<typeof client>, board: Board): Promise<Card[]> {
  try {
    return await get<Card[]>(`${API}/boards/${board.id}/cards?page=0&per_page=500`)
  } catch (error) {
    // Older Boards versions have no /cards endpoint: read the card blocks instead.
    if (!(error instanceof MattermostError) || error.status !== 404) throw error
    return (await get<Block[]>(`${API}/boards/${board.id}/blocks?all=true`)).filter((block) => block.type === 'card').map(cardFromBlock)
  }
}

async function usernames(get: ReturnType<typeof client>, ids: Iterable<string>): Promise<void> {
  for (const id of new Set(ids)) {
    if (userCache.has(id) || !/^[a-z0-9]{26}$/.test(id)) continue
    try {
      const user = await get<{ username: string }>(`/api/v4/users/${id}`)
      userCache.set(id, user.username)
    } catch { userCache.set(id, 'someone') }
  }
}

const cardBoards = new Map<string, Board>()
const cardData = new Map<string, Card>()

/** Every card on the boards this account belongs to (optionally only `onlyBoards`). */
export async function readBoards(config: MattermostConfig, onlyBoards: string[] = [], request: Fetch = fetch): Promise<BoardsData> {
  const get = client(config, request)
  const me = await get<{ id: string; username: string }>('/api/v4/users/me')
  userCache.set(me.id, me.username)
  const teams = await get<{ id: string; display_name: string }[]>('/api/v4/users/me/teams')
  const boards: Board[] = []
  for (const team of teams) {
    const list = await get<Board[]>(`${API}/teams/${team.id}/boards`).catch((error: unknown) => {
      if (error instanceof MattermostError && error.status === 404) throw new MattermostError('Mattermost Boards is not available on this server (the Boards plugin did not answer).', 404)
      throw error
    })
    boards.push(...list.filter((board) => !board.isTemplate))
  }
  const wanted = onlyBoards.length ? boards.filter((board) => onlyBoards.some((item) => item === board.id || item.toLowerCase() === board.title.toLowerCase())) : boards
  const tasks: Task[] = []
  const summaries: KanbanBoard[] = []
  const failed: string[] = []
  for (const board of wanted) {
    let cards: Card[]
    try { cards = (await cardsOf(get, board)).filter((card) => !card.isTemplate && !card.deleteAt) } catch { failed.push(board.title); continue }
    const people = (board.cardProperties ?? []).filter((template) => template.type === 'person' || template.type === 'multiPerson')
    await usernames(get, cards.flatMap((card) => people.flatMap((template) => [card.properties[template.id] ?? []].flat())))
    const status = statusTemplate(board)
    const name = `${board.icon ? `${board.icon} ` : ''}${board.title}`
    for (const card of cards) {
      const assigneeId = people.map((template) => single(card.properties[template.id])).find(Boolean)
      cardBoards.set(card.id, board)
      cardData.set(card.id, card)
      tasks.push({ id: card.id, title: `${card.icon ? `${card.icon} ` : ''}${card.title || 'Untitled'}`, status: normalizeStatus(optionValue(status, card.properties)), board: name, ...(assigneeId ? { assignee: userCache.get(assigneeId) ?? 'someone' } : {}) })
    }
    summaries.push({ slug: name, name, current: false, total: cards.length })
  }
  return { boards: summaries, tasks, failed, me: me.username }
}

function formatProperty(template: PropertyTemplate, value: string | string[] | undefined): string | undefined {
  if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) return undefined
  const values = [value].flat()
  if (template.type === 'select' || template.type === 'multiSelect') return values.map((id) => template.options?.find((option) => option.id === id)?.value ?? id).join(', ')
  if (template.type === 'person' || template.type === 'multiPerson') return values.map((id) => userCache.get(id) ?? 'someone').join(', ')
  if (template.type === 'date') {
    try {
      const range = JSON.parse(values[0]) as { from?: number; to?: number }
      const day = (time?: number) => (time ? new Date(time).toISOString().slice(0, 10) : '')
      return range.to ? `${day(range.from)} → ${day(range.to)}` : day(range.from)
    } catch { return values[0] }
  }
  if (template.type === 'checkbox') return values[0] === 'true' ? 'Yes' : 'No'
  return values.join(', ')
}

function orderIds(order: (string | string[])[]): string[] {
  return order.flat()
}

/** Full detail of one card already listed: its properties, description and comments. */
export async function readCard(config: MattermostConfig, cardId: string, request: Fetch = fetch): Promise<TaskDetail | null> {
  const board = cardBoards.get(cardId)
  const card = cardData.get(cardId)
  if (!board || !card) return null
  const get = client(config, request)
  const blocks = (await get<Block[]>(`${API}/boards/${board.id}/blocks?parent_id=${cardId}`)).filter((block) => !block.deleteAt)
  await usernames(get, blocks.map((block) => block.createdBy ?? ''))
  const byId = new Map(blocks.map((block) => [block.id, block]))
  const content = orderIds(card.contentOrder).map((id) => byId.get(id)).filter((block): block is Block => Boolean(block))
  const lines = content.map((block) => block.type === 'checkbox' ? `${block.fields?.value ? '☑' : '☐'} ${block.title}` : block.type === 'divider' ? '———' : block.type === 'image' ? '[image]' : block.title).filter(Boolean)
  const properties = (board.cardProperties ?? []).map((template) => [template.name, formatProperty(template, card.properties[template.id])] as const).filter(([, value]) => value)
  const status = optionValue(statusTemplate(board), card.properties)
  return {
    id: card.id,
    title: card.title || 'Untitled',
    status: status ?? normalizeStatus(undefined),
    assignee: properties.find(([name]) => /assign|owner|person/i.test(name))?.[1],
    workspace: `${board.icon ? `${board.icon} ` : ''}${board.title}`,
    skills: [],
    ...(card.createAt ? { createdAt: new Date(card.createAt).toISOString() } : {}),
    ...(card.createdBy ? { createdBy: userCache.get(card.createdBy) ?? 'someone' } : {}),
    body: [...properties.map(([name, value]) => `${name}: ${value}`), ...(lines.length ? ['', ...lines] : [])].join('\n'),
    parents: [],
    children: [],
    comments: blocks.filter((block) => block.type === 'comment').sort((a, b) => (a.createAt ?? 0) - (b.createAt ?? 0)).map((block) => ({ author: userCache.get(block.createdBy ?? '') ?? 'someone', body: block.title, ...(block.createAt ? { createdAt: new Date(block.createAt).toISOString() } : {}) })),
    events: [],
    runs: [],
  }
}

/** Link that opens the card's board in Mattermost. */
export function boardUrl(config: MattermostConfig, cardId: string): string | undefined {
  const board = cardBoards.get(cardId)
  return board ? `${config.url.trim().replace(/\/+$/, '')}/boards/team/${board.teamId}/${board.id}` : undefined
}
