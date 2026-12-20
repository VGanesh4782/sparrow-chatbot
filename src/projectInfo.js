// IMPORTANT: Any VITE_* environment variable is embedded into the public browser bundle.
// Never place API keys, tokens, or other secrets in VITE_* variables.
const rawRepoUrl = import.meta.env.VITE_GITHUB_REPO_URL?.trim() || ''

export function isValidHttpsUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('https://')) return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export const projectInfo = {
  name: 'Sparrow',
  tagline: 'A calm, dual-provider chat workspace for local and cloud AI.',
  description:
    'Single-page React chatbot backed by a lightweight, zero-dependency Node.js HTTP server supporting both a local Magnitude OpenAI-compatible model and the Google Gemini REST API. Conversations persist strictly in your browser’s localStorage with no accounts or database.',
  repoUrl: isValidHttpsUrl(rawRepoUrl) ? rawRepoUrl : '',
  architectureHighlights: [
    'Dual providers: Local Magnitude (/inference/v1) and Google Gemini REST API',
    'Split hosting ready: static frontend on GitHub Pages + Node.js API on Render',
    'Server-side secret handling via .env / host env vars (never bundled into frontend JS)',
    'Browser-only localStorage persistence for chats and provider choice (no database)',
  ],
  technologies: [
    { name: 'React 19', detail: 'react ^19.2.8, react-dom ^19.2.8' },
    { name: 'Vite 8', detail: 'vite ^8.3.0 with /api dev proxy' },
    { name: 'Node.js HTTP Server', detail: 'server.js — zero extra runtime dependencies' },
    { name: 'Local Magnitude API', detail: 'OpenAI-compatible /inference/v1 endpoint' },
    { name: 'Google Gemini REST API', detail: 'Configured via GEMINI_MODEL (default gemini-3.5-flash-lite)' },
    { name: 'Plain JSX & CSS', detail: 'Responsive layout with prefers-reduced-motion' },
    { name: 'Oxlint & React Compiler', detail: 'oxlint ^1.81.0, babel-plugin-react-compiler ^1.0.0' },
  ],
  files: [
    { path: 'src/App.jsx', role: 'Chat UI, bubble layout, provider switcher, Personal space menu, and Project Info modal' },
    { path: 'src/App.css', role: 'Layout, chat bubbles, dark sidebar popover, modal, responsive, and reduced-motion styles' },
    { path: 'src/projectInfo.js', role: 'Single source of truth for project metadata, technologies, file tree, and repo URL' },
    { path: 'src/main.jsx', role: 'React root entry point' },
    { path: 'src/index.css', role: 'Global base styles and typography' },
    { path: 'src/assets/', role: 'Static starter assets (hero.png, react.svg, vite.svg)' },
    { path: 'src/components/', role: 'Unused React practice/demo components (not imported by Sparrow)' },
    { path: 'server.js', role: 'Quote-safe .env loader, /api/providers, /api/chat, /api/title (Magnitude + Gemini), static serving' },
    { path: 'dev.js', role: 'Runs Vite dev server and Node API server together' },
    { path: 'vite.config.js', role: 'Vite config with dynamic VITE_BASE_PATH and /api proxy to http://localhost:3001' },
    { path: '.github/workflows/deploy.yml', role: 'GitHub Actions workflow deploying dist/ to GitHub Pages' },
    { path: 'index.html', role: 'HTML entry document, page metadata, and title' },
    { path: 'public/', role: 'Public static icons (favicon.svg, icons.svg)' },
    { path: 'package.json', role: 'Scripts and dependency manifest' },
    { path: '.env.example', role: 'Safe template documenting optional and required environment variables' },
    { path: '.oxlintrc.json', role: 'Oxlint configuration' },
    { path: 'PROJECT_HANDOFF.md', role: 'Architecture overview, setup guide, limitations, and verification log' },
    { path: 'README.md', role: 'Quick-start and production commands' },
  ],
}
