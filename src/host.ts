/** Ruang for Claude Code: asks the VS Code extension to run one of its webview commands. */
export type HostCommand = 'connectMattermost' | 'openCard' | 'workOnCard'

export function runHostCommand(command: HostCommand, arg?: string): void {
  const host = (window as unknown as { ruangHost?: { run(command: string, arg?: string): void } }).ruangHost
  host?.run(command, arg)
}
