// Ruang for VS Code: the 3D office as a panel next to Claude Code.
import * as vscode from 'vscode'
import { handleApi } from './api.ts'

interface ApiRequest { type: 'api'; id: number; url: string }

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
  panel.webview.onDidReceiveMessage(async (message: ApiRequest) => {
    if (message?.type !== 'api' || typeof message.url !== 'string') return
    let response
    try {
      response = await handleApi(message.url)
    } catch (error) {
      console.error('Ruang request failed:', error)
      response = { status: 500, body: { error: 'Internal error' } }
    }
    void panel?.webview.postMessage({ type: 'api', id: message.id, ...response })
  }, undefined, context.subscriptions)
  panel.onDidDispose(() => { panel = undefined }, undefined, context.subscriptions)
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(vscode.commands.registerCommand('ruang.openOffice', () => openOffice(context)))
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  item.text = '$(organization) Ruang'
  item.tooltip = 'Open the Ruang 3D office'
  item.command = 'ruang.openOffice'
  item.show()
  context.subscriptions.push(item)
}

export function deactivate(): void {}
