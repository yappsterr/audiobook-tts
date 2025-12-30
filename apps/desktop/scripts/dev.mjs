import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

// dev.mjs lives in: apps/desktop/scripts/dev.mjs
// appsDir is: apps/
const APPS_DIR = resolve(__dirname, '..', '..')
const DESKTOP_DIR = resolve(APPS_DIR, 'desktop')
const ENGINE_DIR = resolve(APPS_DIR, 'engine')

const ENGINE_PORT = 7777
const ENGINE_ORIGIN = `http://127.0.0.1:${ENGINE_PORT}`

function getArgValue(flag) {
  const idx = process.argv.findIndex((a) => a === flag || a.startsWith(flag + '='))
  if (idx === -1) return null
  const a = process.argv[idx]
  if (a.includes('=')) return a.split('=')[1]
  return process.argv[idx + 1] ?? null
}

const UI_PORT = Number(getArgValue('--port') ?? 5174)

const isWin = process.platform === 'win32'
const npmCmd = isWin ? 'npm.cmd' : 'npm'
const pythonCmd = process.env.PYTHON || (isWin ? 'python' : 'python3')

const venvDir = resolve(ENGINE_DIR, '.venv')
const venvPython = isWin ? resolve(venvDir, 'Scripts', 'python.exe') : resolve(venvDir, 'bin', 'python')

function run(command, args, opts = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...opts })
    child.on('error', (err) => reject(err))
    child.on('close', (code) => {
      if (code === 0) resolvePromise()
      else reject(new Error(`${command} exited with code ${code}`))
    })
  })
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function engineHealthy() {
  try {
    const res = await fetch(`${ENGINE_ORIGIN}/healthz`)
    return res.ok
  } catch {
    return false
  }
}

async function ensureEngine() {
  if (await engineHealthy()) {
    console.log(`[dev] Engine already running at ${ENGINE_ORIGIN}`)
    return
  }

  console.log('[dev] Engine not running — bootstrapping…')

  if (!existsSync(venvPython)) {
    console.log('[dev] Creating venv in apps/engine/.venv')
    await run(pythonCmd, ['-m', 'venv', '.venv'], { cwd: ENGINE_DIR, shell: false })
  }

  console.log('[dev] Installing engine (editable)')
  await run(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip'], { cwd: ENGINE_DIR, shell: false })
  await run(venvPython, ['-m', 'pip', 'install', '-e', '.'], { cwd: ENGINE_DIR, shell: false })

  console.log('[dev] Starting engine…')
  // Keep running; don't await.
  spawn(
    venvPython,
    ['-m', 'uvicorn', 'audiobook_engine.api.main:app', '--reload', '--port', String(ENGINE_PORT)],
    {
      cwd: ENGINE_DIR,
      stdio: 'inherit',
      shell: false,
      env: {
        ...process.env,
      },
    },
  )

  // Wait until healthy
  for (let i = 0; i < 60; i++) {
    if (await engineHealthy()) {
      console.log(`[dev] Engine healthy: ${ENGINE_ORIGIN}`)
      return
    }
    await sleep(250)
  }
  throw new Error('Engine failed to start')
}

async function startVite() {
  console.log('[dev] Starting Vite…')
  // shell:true to avoid Windows spawn issues with .cmd scripts
  spawn(npmCmd, ['run', 'ui', '--', '--port', String(UI_PORT), '--strictPort'], {
    cwd: DESKTOP_DIR,
    stdio: 'inherit',
    shell: true,
    env: {
      ...process.env,
    },
  })
}

async function main() {
  console.log(`[dev] UI port: ${UI_PORT}`)
  console.log(`[dev] Engine origin: ${ENGINE_ORIGIN}`)
  await ensureEngine()
  await startVite()
}

main().catch((err) => {
  console.error('[dev] Failed:', err?.stack || err?.message || String(err))
  process.exit(1)
})
