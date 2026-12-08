import { describe, expect, it } from 'vitest'
import { boardUrl, MattermostError, normalizeStatus, readBoards, readCard } from './boards.ts'

const ME = 'u'.repeat(26)
const ANA = 'a'.repeat(26)
const config = { url: 'https://mm.example.com/', token: 't'.repeat(26) }
const board = {
  id: 'b1', teamId: 'team1', title: 'Sprint', icon: '🚀',
  cardProperties: [
    { id: 'pStatus', name: 'Status', type: 'select', options: [{ id: 'o1', value: 'Not Started' }, { id: 'o2', value: 'In Progress' }, { id: 'o3', value: 'Completed 🙌' }] },
    { id: 'pOwner', name: 'Assignee', type: 'person' },
    { id: 'pDue', name: 'Due', type: 'date' },
  ],
}
const cards = [
  { id: 'c1', boardId: 'b1', title: 'Fix login timeout', properties: { pStatus: 'o2', pOwner: ME, pDue: '{"from":1796688000000}' }, contentOrder: ['t1', 'x1'], createdBy: ANA, createAt: 1796600000000 },
  { id: 'c2', boardId: 'b1', title: 'Write docs', properties: { pStatus: 'o3', pOwner: ANA }, contentOrder: [] },
  { id: 'c3', boardId: 'b1', title: 'Template', isTemplate: true, properties: {}, contentOrder: [] },
]

function server(routes: Record<string, unknown>, seen: { url: string; headers: Record<string, string> }[] = []): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    seen.push({ url, headers: init?.headers as Record<string, string> })
    const path = url.replace('https://mm.example.com', '')
    if (!(path in routes)) return new Response('{}', { status: 404 })
    const body = routes[path]
    return typeof body === 'number' ? new Response('{}', { status: body }) : new Response(JSON.stringify(body), { status: 200 })
  }) as typeof fetch
}

const routes = {
  '/api/v4/users/me': { id: ME, username: 'amiin' },
  '/api/v4/users/me/teams': [{ id: 'team1', display_name: 'Team' }],
  '/plugins/focalboard/api/v2/teams/team1/boards': [board, { id: 'tpl', teamId: 'team1', title: 'Tpl', isTemplate: true }],
  '/plugins/focalboard/api/v2/boards/b1/cards?page=0&per_page=500': cards,
  [`/api/v4/users/${ANA}`]: { username: 'ana' },
  '/plugins/focalboard/api/v2/boards/b1/blocks?parent_id=c1': [
    { id: 't1', type: 'text', title: 'Users are logged out after 5 minutes.' },
    { id: 'x1', type: 'checkbox', title: 'Reproduce', fields: { value: true } },
    { id: 'm1', type: 'comment', title: 'Seen on staging too', createdBy: ANA, createAt: 1796610000000 },
  ],
}

describe('Mattermost Boards', () => {
  it('maps common status names to Ruang columns', () => {
    expect(['Not Started', 'In Progress', 'Blocked', 'In Review', 'Completed 🙌', 'Archived', 'Ready', 'Icebox', undefined].map(normalizeStatus))
      .toEqual(['todo', 'running', 'blocked', 'review', 'done', 'archived', 'ready', 'icebox', 'todo'])
  })

  it('reads the cards of every board, read-only and with the token', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = []
    const data = await readBoards(config, [], server(routes, seen))
    expect(data.me).toBe('amiin')
    expect(data.boards).toEqual([{ slug: '🚀 Sprint', name: '🚀 Sprint', current: false, total: 2 }])
    expect(data.tasks).toEqual([
      { id: 'c1', title: 'Fix login timeout', status: 'running', board: '🚀 Sprint', assignee: 'amiin' },
      { id: 'c2', title: 'Write docs', status: 'done', board: '🚀 Sprint', assignee: 'ana' },
    ])
    expect(seen.every((request) => request.headers.Authorization === `Bearer ${config.token}` && request.headers['X-Requested-With'] === 'XMLHttpRequest')).toBe(true)
    expect(boardUrl(config, 'c1')).toBe('https://mm.example.com/boards/team/team1/b1')
  })

  it('shows a card with its properties, content and comments', async () => {
    const request = server(routes)
    await readBoards(config, [], request)
    const detail = await readCard(config, 'c1', request)
    expect(detail).toMatchObject({ title: 'Fix login timeout', status: 'In Progress', assignee: 'amiin', createdBy: 'ana', workspace: '🚀 Sprint' })
    expect(detail?.body).toBe('Status: In Progress\nAssignee: amiin\nDue: 2026-12-08\n\nUsers are logged out after 5 minutes.\n☑ Reproduce')
    expect(detail?.comments).toEqual([{ author: 'ana', body: 'Seen on staging too', createdAt: new Date(1796610000000).toISOString() }])
  })

  it('filters boards by title and falls back to card blocks on older servers', async () => {
    const older = { ...routes, '/plugins/focalboard/api/v2/boards/b1/cards?page=0&per_page=500': undefined } as Record<string, unknown>
    delete older['/plugins/focalboard/api/v2/boards/b1/cards?page=0&per_page=500']
    older['/plugins/focalboard/api/v2/boards/b1/blocks?all=true'] = [{ id: 'c9', boardId: 'b1', type: 'card', title: 'Old card', fields: { properties: { pStatus: 'o1' }, contentOrder: [] } }, { id: 'v1', type: 'view', title: 'Board view' }]
    const data = await readBoards(config, ['sprint'], server(older))
    expect(data.tasks).toEqual([{ id: 'c9', title: 'Old card', status: 'todo', board: '🚀 Sprint' }])
    expect((await readBoards(config, ['other'], server(routes))).tasks).toEqual([])
  })

  it('explains a refused token', async () => {
    await expect(readBoards(config, [], server({ '/api/v4/users/me': 401 }))).rejects.toThrow(MattermostError)
    await expect(readBoards(config, [], server({ '/api/v4/users/me': 401 }))).rejects.toThrow(/refused the token/)
  })
})
