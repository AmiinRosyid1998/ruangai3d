// Routes the UI's `fetch('/api/...')` calls to the extension over postMessage.
interface VsCodeApi { postMessage(message: unknown): void }
declare function acquireVsCodeApi(): VsCodeApi

interface ApiReply { type: 'api'; id: number; status: number; body: unknown }

const TIMEOUT_MS = 30_000

export function installBridge(): void {
  const vscode = acquireVsCodeApi()
  ;(window as unknown as { ruangHost: unknown }).ruangHost = { run: (command: string, arg?: string) => vscode.postMessage({ type: 'command', command, arg }) }
  const pending = new Map<number, (reply: ApiReply) => void>()
  let next = 1
  window.addEventListener('message', (event: MessageEvent<ApiReply>) => {
    const reply = event.data
    if (reply?.type !== 'api') return
    pending.get(reply.id)?.(reply)
    pending.delete(reply.id)
  })
  const nativeFetch = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const path = url.startsWith('/') ? url : (() => { try { return new URL(url).pathname + new URL(url).search } catch { return url } })()
    if (!path.startsWith('/api/')) return nativeFetch(input, init)
    // The extension is read-only: changes (access code, profile lock) do not apply here.
    if (init?.method && init.method.toUpperCase() !== 'GET') return Promise.resolve(new Response(JSON.stringify({ error: 'Not available in Ruang for VS Code.' }), { status: 501, headers: { 'Content-Type': 'application/json' } }))
    const id = next++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new TypeError('Ruang extension did not answer.')) }, TIMEOUT_MS)
      pending.set(id, (reply) => {
        clearTimeout(timer)
        resolve(new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } }))
      })
      vscode.postMessage({ type: 'api', id, url: path })
    })
  }
}

