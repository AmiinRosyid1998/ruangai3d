/// <reference types="vite/client" />
/**
 * Which Ruang this build is: the Hermes mission control (default) or Ruang for Claude Code,
 * the VS Code extension (built with VITE_RUANG_EDITION=claude-code, see vite.webview.config.ts).
 */
export const CLAUDE_CODE = import.meta.env.VITE_RUANG_EDITION === 'claude-code'
