import { spawn } from 'node:child_process'

const processes = [
  spawn(process.execPath, ['server.js'], { stdio: 'inherit' }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { stdio: 'inherit' }),
]
let shuttingDown = false

function shutdown(code = 0) {
  if (shuttingDown) return
  shuttingDown = true
  for (const child of processes) {
    if (child.exitCode === null) child.kill()
  }
  process.exitCode = code
}

for (const child of processes) {
  child.on('error', (error) => {
    console.error('Could not start a development server:', error.message)
    shutdown(1)
  })
  child.on('exit', (code) => {
    if (!shuttingDown) shutdown(code || 0)
  })
}

process.on('SIGINT', () => shutdown())
process.on('SIGTERM', () => shutdown())
