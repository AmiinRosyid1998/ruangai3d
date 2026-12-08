// Ruang for VS Code: the 3D office as a panel next to Claude Code.
import * as vscode from 'vscode'
import { cardForPrompt, cardPrompt, clearTaskCache, handleApi, type ApiHost } from './api.ts'
import { boardUrl, MattermostError, readBoards, type MattermostConfig } from './mattermost/boards.ts'

interface ApiRequest { type: 'api'; id: number; url: string }
interface HostCommand { type: 'command'; command: string; arg?: string }

const TOKEN_KEY = 'ruang.mattermost.token'
let panel: vscode.WebviewPanel | undefined

function nonce(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  return Array.from({ length: 32 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('')
}

function html(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const media = vscode.Uri.joinPath(extensionUri, 'media')
  const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'webview.js'))
  const style = webview.asWebviewUri(vscode.Uri.joinPath(media, 'webview.css'))
  const token = nonce()
  // Scripts load only from the extension; the three.js chunk is imported from the same folder.
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data: blob:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource}`,
    `script-src 'nonce-${token}' ${webview.cspSource}`,
  ].join('; ')
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${style}">
  <title>Ruang</title>
</head>
<body>
  <div id="root"></div>
  <script type="module" nonce="${token}" src="${script}"></script>
</body>
</html>`
}

function settings() {
  return vscode.workspace.getConfiguration('ruang')
}

function host(context: vscode.ExtensionContext): ApiHost {
  return {
    async mattermost() {
      const url = settings().get<string>('mattermost.url', '').trim()
      const token = await context.secrets.get(TOKEN_KEY)
      return url && token ? { url, token } : undefined
    },
    boards: () => settings().get<string[]>('mattermost.boards', []),
  }
}

/** Asks for the server and a personal access token; the token is kept in VS Code's secret storage. */
async function connectMattermost(context: vscode.ExtensionContext): Promise<void> {
  const url = await vscode.window.showInputBox({
    title: 'Connect Mattermost Boards (1/2)',
    prompt: 'Your Mattermost server address',
    placeHolder: 'https://mattermost.example.com',
    value: settings().get<string>('mattermost.url', ''),
    ignoreFocusOut: true,
    validateInput: (value) => /^https?:\/\/[^\s/]+/i.test(value.trim()) ? undefined : 'Enter the full address, starting with https://',
  })
  if (!url) return
  const token = await vscode.window.showInputBox({
    title: 'Connect Mattermost Boards (2/2)',
    prompt: 'A personal access token (Mattermost: Profile → Security → Personal Access Tokens). Ruang only reads with it.',
    password: true,
    ignoreFocusOut: true,
    validateInput: (value) => value.trim().length >= 20 ? undefined : 'Paste the token (it is about 26 characters)',
  })
  if (!token) return
  const config: MattermostConfig = { url: url.trim().replace(/\/+$/, ''), token: token.trim() }
  try {
    const data = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Reading Mattermost Boards…' }, () => readBoards(config))
    await settings().update('mattermost.url', config.url, vscode.ConfigurationTarget.Global)
    await context.secrets.store(TOKEN_KEY, config.token)
    clearTaskCache()
    void vscode.window.showInformationMessage(`Connected to Mattermost as @${data.me}: ${data.boards.length} board${data.boards.length === 1 ? '' : 's'}, ${data.tasks.length} card${data.tasks.length === 1 ? '' : 's'}.`)
  } catch (error) {
    void vscode.window.showErrorMessage(error instanceof MattermostError ? error.message : `Mattermost Boards could not be read: ${(error as Error).message}`)
  }
}

async function disconnectMattermost(context: vscode.ExtensionContext): Promise<void> {
  await context.secrets.delete(TOKEN_KEY)
  clearTaskCache()
  void vscode.window.showInformationMessage('Mattermost Boards disconnected. The token was removed from VS Code.')
}

async function runHostCommand(context: vscode.ExtensionContext, message: HostCommand): Promise<void> {
  if (message.command === 'connectMattermost') await connectMattermost(context)
  else if (message.command === 'workOnCard' && message.arg) {
    const card = await cardForPrompt(host(context), message.arg)
    if (!card) { void vscode.window.showErrorMessage('This card could not be read from Mattermost.'); return }
    await vscode.env.clipboard.writeText(cardPrompt(card))
    void vscode.window.showInformationMessage(`Prompt for "${card.title}" copied. Paste it into Claude Code (Ctrl+V); the office links that session to the card.`)
  } else if (message.command === 'openCard' && message.arg) {
    const config = await host(context).mattermost()
    const link = config && boardUrl(config, message.arg)
    if (link) await vscode.env.openExternal(vscode.Uri.parse(link))
  }
}

function openOffice(context: vscode.ExtensionContext): void {
  if (panel) { panel.reveal(vscode.ViewColumn.Beside); return }
  panel = vscode.window.createWebviewPanel('ruang.office', 'Ruang · Office', vscode.ViewColumn.Beside, {
    enableScripts: true,
    // The 3D scene is costly to rebuild; keep it while the tab is in the background.
    retainContextWhenHidden: true,
    localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'media')],
  })
  panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'resources', 'icon.svg')
  panel.webview.html = html(panel.webview, context.extensionUri)
  const api = host(context)
  panel.webview.onDidReceiveMessage(async (message: ApiRequest | HostCommand) => {
    if (message?.type === 'command' && typeof message.command === 'string') { await runHostCommand(context, message); return }
    if (message?.type !== 'api' || typeof message.url !== 'string') return
    let response
    try {
      response = await handleApi(message.url, api)
    } catch (error) {
      console.error('Ruang request failed:', error)
      response = { status: 500, body: { error: 'Internal error' } }
    }
    void panel?.webview.postMessage({ type: 'api', id: message.id, ...response })
  }, undefined, context.subscriptions)
  panel.onDidDispose(() => { panel = undefined }, undefined, context.subscriptions)
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('ruang.openOffice', () => openOffice(context)),
    vscode.commands.registerCommand('ruang.connectMattermost', () => connectMattermost(context)),
    vscode.commands.registerCommand('ruang.disconnectMattermost', () => disconnectMattermost(context)),
    vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration('ruang.mattermost')) clearTaskCache() }),
  )
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  item.text = '$(organization) Ruang'
  item.tooltip = 'Open the Ruang 3D office'
  item.command = 'ruang.openOffice'
  item.show()
  context.subscriptions.push(item)
}

export function deactivate(): void {}
