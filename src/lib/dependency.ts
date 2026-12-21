/**
 * Dependency checking utilities.
 */

import { execSync } from 'child_process'
import { execFileSync, homeDir } from './exec'
import { resolveBinary } from './upgrade'
import { existsSync, readFileSync } from 'fs'
import { join, basename } from 'path'
import type { DependencyCheck, DoctorResult, LedgerCheck } from '../types'
import { detectPlatform, getInstallCommand, getPlatformInfo, type Platform } from './platform'
import { dataDir as resolveDataDir } from './paths'
import { classifyVerifyFailure, findPython, PYTHON_MIN_VERSION } from './python'
import { listSpaces } from './space'
import { harnessConfigs } from './harness'

function commandExists(cmd: string): boolean {
  // Same lookup init uses, so doctor and the installer cannot disagree about
  // whether a tool is there.
  return resolveBinary(cmd) !== null
}

function getVersion(cmd: string, versionFlag = '--version'): string | undefined {
  try {
    const output = execSync(`${cmd} ${versionFlag}`, { encoding: 'utf-8', stdio: 'pipe' })
    // Extract version number from output
    const match = output.match(/(\d+\.\d+(\.\d+)?)/)?.[0]
    return match ?? output.trim().split('\n')[0]?.slice(0, 30)
  } catch {
    return undefined
  }
}

function getGitConfig(key: string): string | undefined {
  try {
    return execSync(`git config --global ${key}`, { encoding: 'utf-8', stdio: 'pipe' }).trim()
  } catch {
    return undefined
  }
}

function checkGitHubAuth(): { authenticated: boolean; user?: string } {
  try {
    const output = execSync('gh auth status 2>&1', { encoding: 'utf-8', stdio: 'pipe' })
    const userMatch = output.match(/Logged in to github\.com.*account (\S+)/i)
    return { authenticated: true, user: userMatch?.[1] }
  } catch {
    return { authenticated: false }
  }
}

export interface GitStatus {
  installed: boolean
  version?: string
  configured: boolean
  userName?: string
  userEmail?: string
  githubAuth: boolean
  githubUser?: string
}

export function checkGitDetailed(): GitStatus {
  const installed = commandExists('git')
  if (!installed) {
    return { installed: false, configured: false, githubAuth: false }
  }

  const userName = getGitConfig('user.name')
  const userEmail = getGitConfig('user.email')
  const configured = !!(userName && userEmail)

  const ghInstalled = commandExists('gh')
  let githubAuth = false
  let githubUser: string | undefined

  if (ghInstalled) {
    const ghStatus = checkGitHubAuth()
    githubAuth = ghStatus.authenticated
    githubUser = ghStatus.user
  }

  return {
    installed: true,
    version: getVersion('git'),
    configured,
    userName,
    userEmail,
    githubAuth,
    githubUser,
  }
}

function checkGit(platform: Platform): DependencyCheck {
  const status = checkGitDetailed()
  return {
    name: 'git',
    required: true,
    installed: status.installed,
    version: status.version,
    installCommand: status.installed ? undefined : getInstallCommand('git', platform) ?? undefined,
  }
}

/** Minimum Node.js version required by @datacore-one/mcp (>=22) and @plur-ai/mcp (>=22.13). */
export const NODE_MIN_VERSION = '22.13'
const NODE_MIN_MAJOR = 22
const NODE_MIN_MINOR = 13

/** Return true if a Node.js version string (e.g. `v22.13.0`, `24.22.1`) is >= 22.13. */
export function nodeMeetsMin(version: string | undefined): boolean {
  if (!version) return false
  const cleaned = version.trim().replace(/^v/i, '').split('-')[0] ?? ''
  const match = cleaned.match(/^(\d+)\.(\d+)/)
  if (!match) return false
  const major = parseInt(match[1] ?? '0', 10)
  const minor = parseInt(match[2] ?? '0', 10)
  return major > NODE_MIN_MAJOR || (major === NODE_MIN_MAJOR && minor >= NODE_MIN_MINOR)
}

function checkNode(platform: Platform): DependencyCheck {
  const installed = commandExists('node')
  let version: string | undefined
  let meetsMin = false

  if (installed) {
    version = getVersion('node', '-v')
    meetsMin = nodeMeetsMin(version)
  }

  return {
    name: 'node',
    required: true,
    installed: installed && meetsMin,
    version,
    installCommand: (!installed || !meetsMin) ? getInstallCommand('node', platform) ?? undefined : undefined,
  }
}

function checkPython(platform: Platform): DependencyCheck {
  // Try python3 first, then python
  let installed = commandExists('python3')
  let cmd = 'python3'
  if (!installed) {
    installed = commandExists('python')
    cmd = 'python'
  }

  let version: string | undefined
  let meetsMin = false

  if (installed) {
    version = getVersion(cmd, '--version')
    // >= 3.10, NOT 3.9. Datacore's ledger modules use PEP-604 unions at
    // import time, so 3.9 does not degrade — it raises TypeError before
    // running anything. Reporting 3.9 as satisfying the requirement told
    // macOS users their install was fine when the ledger could not load.
    const match = version?.match(/(\d+)\.(\d+)/)
    if (match) {
      const major = parseInt(match[1] ?? '0', 10)
      const minor = parseInt(match[2] ?? '0', 10)
      meetsMin = major > 3 || (major === 3 && minor >= 10)
    }
  }

  return {
    name: 'python',
    required: true,
    installed: installed && meetsMin,
    version,
    installCommand: (!installed || !meetsMin) ? getInstallCommand('python', platform) ?? undefined : undefined,
  }
}

function checkGh(platform: Platform): DependencyCheck {
  const installed = commandExists('gh')
  let authenticated = false
  if (installed) {
    try {
      execSync('gh auth status', { stdio: 'pipe' })
      authenticated = true
    } catch {
      // Not authenticated
    }
  }
  return {
    name: 'gh',
    required: false,
    installed: installed && authenticated,
    version: installed ? getVersion('gh') : undefined,
    installCommand: installed
      ? (authenticated ? undefined : 'gh auth login')
      : getInstallCommand('gh', platform) ?? undefined,
  }
}

function checkClaude(platform: Platform): DependencyCheck {
  const installed = commandExists('claude')
  return {
    name: 'claude',
    required: false,
    installed,
    version: installed ? getVersion('claude', '--version') : undefined,
    installCommand: installed ? undefined : getInstallCommand('claude', platform) ?? undefined,
  }
}

function checkMcp(platform: Platform): DependencyCheck {
  const installed = commandExists('datacore-mcp')
  return {
    name: 'datacore-mcp',
    required: false,
    installed,
    version: installed ? getVersion('datacore-mcp', '--version') : undefined,
    installCommand: installed ? undefined : getInstallCommand('datacore-mcp', platform) ?? undefined,
  }
}

/**
 * PLUR, the memory server.
 *
 * `datacore doctor` checked datacore-mcp and not this one, while install.txt
 * tells the user to verify BOTH and llms.txt says an install without PLUR
 * "forgets every correction between sessions". So the documented verification
 * step returned a clean bill of health for exactly the install the docs call
 * broken, and the user would only find out session by session, as nothing they
 * corrected stuck.
 */
function checkPlurMcp(platform: Platform): DependencyCheck {
  const installed = commandExists('plur-mcp')
  return {
    name: 'plur-mcp',
    required: false,
    installed,
    version: installed ? getVersion('plur-mcp', '--version') : undefined,
    installCommand: installed ? undefined : getInstallCommand('plur-mcp', platform) ?? undefined,
  }
}

export function checkCodePermissions(): { enableAll: boolean; mcpAllowed: boolean } {
  const home = homeDir()
  const settingsPaths = [
    join(home, 'Data', '.claude', 'settings.local.json'),
    join(home, 'Data', '.claude', 'settings.json'),
  ]

  let enableAll = false
  let mcpAllowed = false

  for (const p of settingsPaths) {
    try {
      if (existsSync(p)) {
        const content = JSON.parse(readFileSync(p, 'utf-8'))
        if (content?.enableAllProjectMcpServers) enableAll = true
        const allow = content?.permissions?.allow as string[] | undefined
        if (allow?.some((r: string) => r === 'mcp__datacore' || r.startsWith('mcp__datacore__'))) {
          mcpAllowed = true
        }
      }
    } catch {
      // Ignore parse errors
    }
  }

  return { enableAll, mcpAllowed }
}

/**
 * Is Datacore wired into Claude Desktop and Claude Code?
 *
 * `claudeDesktop` is null when the question does not apply: there is no
 * Claude Desktop for Linux, and elsewhere the app may simply not be installed.
 * Reporting "✗ Claude Desktop config" on a headless server sent people
 * looking for a problem that does not exist.
 */
export function checkMcpConfig(opts: { home?: string; platform?: NodeJS.Platform; dataDir?: string } = {}):
  { claudeDesktop: boolean | null; claudeCode: boolean } {
  const home = opts.home ?? homeDir()
  const platform = opts.platform ?? process.platform
  const data = opts.dataDir ?? resolveDataDir()

  let claudeDesktop: boolean | null = null
  if (platform !== 'linux') {
    const desktop = harnessConfigs(home, platform, process.env).find((h) => h.name === 'claude-desktop')!
    if (existsSync(desktop.detect)) {
      claudeDesktop = false
      try {
        if (existsSync(desktop.path)) {
          const content = JSON.parse(readFileSync(desktop.path, 'utf-8'))
          if (content?.mcpServers?.datacore) claudeDesktop = true
        }
      } catch {
        // Ignore parse errors
      }
    }
  }

  // Check Claude Code .mcp.json -- in the data dir, which is not always ~/Data.
  let claudeCode = false
  const mcpJsonPath = join(data, '.mcp.json')
  try {
    if (existsSync(mcpJsonPath)) {
      const content = JSON.parse(readFileSync(mcpJsonPath, 'utf-8'))
      if (content?.mcpServers?.datacore) {
        claudeCode = true
      }
    }
  } catch {
    // Ignore parse errors
  }

  return { claudeDesktop, claudeCode }
}

/**
 * The closing line of `datacore doctor`. Every non-ready status used to print
 * "Missing recommended dependencies" -- including a degraded ledger, with
 * every dependency present.
 */
export function doctorVerdict(status: DoctorResult['status']): { level: 'ok' | 'warn' | 'error'; message: string } {
  switch (status) {
    case 'ready': return { level: 'ok', message: 'System ready for Datacore' }
    case 'missing_required': return { level: 'error', message: 'Missing required dependencies' }
    case 'missing_recommended': return { level: 'warn', message: 'Missing recommended dependencies' }
    case 'ledger_degraded': return { level: 'warn', message: 'Ledger checks failed (see Ledger above)' }
  }
}

export function checkDependencies(): DependencyCheck[] {
  const platform = detectPlatform()

  return [
    checkGit(platform),
    // git-lfs was removed from the installer on 2026-09-21: nothing here
    // uses it, and installing it from source cost one external user about
    // eight silent hours compiling LLVM and Rust. Reporting it as a
    // recommended dependency was the last place it survived -- and
    // platform.ts no longer even has an install command to offer, so the
    // row could only ever say "missing" with no way to act on it.
    checkNode(platform),
    checkPython(platform),
    checkGh(platform),
    checkClaude(platform),
    checkMcp(platform),
    checkPlurMcp(platform),
  ]
}

export function checkDatacore(): { exists: boolean; configured: boolean; spaces: number } {
  const dataDir = resolveDataDir()
  const exists = existsSync(dataDir)
  const configured = exists && existsSync(join(dataDir, '.datacore'))

  let spaces = 0
  if (exists) {
    try {
      const { readdirSync } = require('fs')
      const entries = readdirSync(dataDir, { withFileTypes: true }) as Array<{ isDirectory(): boolean; name: string }>
      spaces = entries.filter(e => e.isDirectory() && /^\d+-/.test(e.name)).length
    } catch {
      // Ignore
    }
  }

  return { exists, configured, spaces }
}

/**
 * Ask the ledger whether it is intact.
 *
 * doctor used to report "System ready for Datacore" from dependency versions
 * and config file presence alone — every one of which can be perfect on an
 * installation whose event chain is broken, whose actor identity resolves to
 * the wrong machine, or whose Python cannot load the ledger at all. After an
 * update, "did it work?" is the only question worth asking, and doctor could
 * not answer it.
 *
 * Each check returns ok:null rather than false when it cannot run, so an
 * installation that predates the ledger reports "not present" instead of
 * "broken" — those need different actions from whoever reads this.
 */
function checkLedger(): LedgerCheck[] {
  const checks: LedgerCheck[] = []
  const root = resolveDataDir()

  const python = findPython(root)
  if (!python) {
    checks.push({
      name: 'python',
      ok: false,
      // Naming the floor matters: macOS ships 3.9 as `python3`, so "install
      // Python" is the wrong instruction and sends people in a circle.
      detail: `no interpreter >= ${PYTHON_MIN_VERSION} found (macOS system python3 is 3.9 and cannot load the ledger) — set DATACORE_PYTHON`,
      fix: `install Python >= ${PYTHON_MIN_VERSION} and set DATACORE_PYTHON to it`,
    })
    return checks
  }
  checks.push({ name: 'python', ok: true, detail: python })

  const taskLedger = join(root, '.datacore', 'lib', 'taskledger.py')
  const ledgerCli = join(root, '.datacore', 'lib', 'ledger_cli.py')

  if (existsSync(taskLedger)) {
    let spaces: string[] = []
    try {
      spaces = listSpaces()
        .map((s) => s.path)
        .filter((p) => existsSync(join(p, 'ledger')))
    } catch {
      spaces = []
    }

    if (spaces.length === 0) {
      checks.push({
        name: 'chains',
        ok: null,
        detail: 'no space carries a task ledger yet',
        fix: 'mkdir -p 0-personal/ledger (or run: datacore update)',
      })
    } else {
      const broken: string[] = []
      const unverifiable: string[] = []
      for (const space of spaces) {
        try {
          execFileSync(python, [taskLedger, '--space', space, 'check'], {
            encoding: 'utf-8',
            timeout: 60000,
            stdio: ['pipe', 'pipe', 'pipe'],
          })
        } catch (err: unknown) {
          if (classifyVerifyFailure(err as { status?: number; stderr?: string }) === 'broken') broken.push(basename(space))
          else unverifiable.push(basename(space))
        }
      }

      if (broken.length > 0) {
        checks.push({
          name: 'chains',
          ok: false,
          detail: `task ledger check failed in ${broken.join(', ')} — do NOT publish; run: taskledger.py check`,
          fix: `python3 .datacore/lib/taskledger.py --space ${broken[0]} check`,
        })
      } else if (unverifiable.length > 0 && unverifiable.length === spaces.length) {
        checks.push({
          name: 'chains',
          ok: null,
          detail: `could not verify ${unverifiable.join(', ')}`,
          fix: `python3 .datacore/lib/taskledger.py --space ${unverifiable[0]} check`,
        })
      } else {
        const n = spaces.length - unverifiable.length
        checks.push({
          name: 'chains',
          ok: true,
          detail: `${n} space(s) verified` + (unverifiable.length ? `, ${unverifiable.length} unverifiable` : ''),
        })
      }
    }

    checks.push({ name: 'transport', ok: true, detail: 'taskledger.py (plain-git merge, never rebase)' })
    return checks
  }

  if (!existsSync(ledgerCli)) {
    checks.push({
      name: 'ledger',
      ok: null,
      detail: 'not present in this installation (pre-ledger) — run: datacore update',
      fix: 'datacore update',
    })
    return checks
  }

  // Verify every writer's hash chain, per space. A space whose chain is broken
  // cannot be folded into trustworthy state, so this is the load-bearing check.
  let spaces: string[] = []
  try {
    spaces = listSpaces()
      .map((s) => s.path)
      .filter((p) => existsSync(join(p, '.datacore', 'events')))
  } catch {
    spaces = []
  }

  if (spaces.length === 0) {
    checks.push({
      name: 'chains',
      ok: null,
      detail: 'no space carries an event log yet',
      fix: 'mkdir -p 0-personal/.datacore/events (and <space>/.datacore/events for each space)',
    })
    return checks
  }

  const broken: string[] = []
  const unverifiable: string[] = []
  for (const space of spaces) {
    try {
      execFileSync(python, [ledgerCli, 'verify', '--space', space], {
        encoding: 'utf-8',
        timeout: 60000,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (err: unknown) {
      // A clean non-zero exit is a verdict (chain broken). A spawn failure or
      // a Python traceback is not — we never got an answer.
      if (classifyVerifyFailure(err as { status?: number; stderr?: string }) === 'broken') broken.push(basename(space))
      else unverifiable.push(basename(space))
    }
  }

  if (broken.length > 0) {
    checks.push({
      name: 'chains',
      ok: false,
      detail: `hash chain broken in ${broken.join(', ')} — do NOT publish; run: ledger_cli.py verify`,
      fix: `python3 .datacore/lib/ledger_cli.py verify --space ${broken[0]}  (then follow .datacore/docs recovery)`,
    })
  } else if (unverifiable.length > 0 && unverifiable.length === spaces.length) {
    checks.push({
      name: 'chains',
      ok: null,
      detail: `could not verify ${unverifiable.join(', ')}`,
      fix: `python3 .datacore/lib/ledger_cli.py verify --space ${unverifiable[0]}  (read the error it prints)`,
    })
  } else {
    const n = spaces.length - unverifiable.length
    checks.push({
      name: 'chains',
      ok: true,
      detail: `${n} space(s) verified` + (unverifiable.length ? `, ${unverifiable.length} unverifiable` : ''),
    })
  }

  // The transport is what makes `datacore update` safe. Its absence is why the
  // CLI falls back to a merge pull, so say so rather than leaving it implied.
  const transport = join(root, '.datacore', 'lib', 'ledger_transport.py')
  checks.push(
    existsSync(transport)
      ? { name: 'transport', ok: true, detail: 'ledger_transport.py (merge, never rebase)' }
      : { name: 'transport', ok: null, detail: 'absent — sync falls back to a plain merge pull', fix: 'datacore update' },
  )

  return checks
}

/**
 * The installation's own gaps -- identity, principals, event logs, the
 * personal inbox, jobs for machines this install does not declare -- from
 * .datacore/lib/install_doctor.py, which owns those rules (INS-4). A doctor
 * that could not run it says so, with a fix, instead of reporting nothing.
 */
function checkInstall(): LedgerCheck[] {
  const root = resolveDataDir()
  const coreScript = join(root, '.datacore', 'lib', 'install_doctor.py')
  const devModuleScript = join(root, '.datacore', 'modules', 'dev', 'lib', 'install_doctor.py')
  const script = existsSync(coreScript) ? coreScript : devModuleScript
  if (!existsSync(script)) {
    return [{ name: 'install', ok: null, detail: 'install_doctor.py not present', fix: 'datacore update' }]
  }
  const python = findPython(root)
  if (!python) {
    return [{
      name: 'install', ok: null, detail: 'no Python to run the installation checks',
      fix: `install Python >= ${PYTHON_MIN_VERSION} and set DATACORE_PYTHON to it`,
    }]
  }
  let out = ''
  try {
    out = execFileSync(python, [script, '--root', root, '--json'], {
      encoding: 'utf-8', timeout: 30000, stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (err: unknown) {
    // Exit 1 means "found gaps": its stdout is still the report.
    out = String((err as { stdout?: string }).stdout ?? '')
  }
  try {
    const parsed = JSON.parse(out.slice(out.indexOf('{'))) as { install?: LedgerCheck[] }
    if (Array.isArray(parsed.install)) return parsed.install
  } catch {
    // fall through
  }
  return [{
    name: 'install', ok: null, detail: 'the installation checks did not answer',
    fix: `${python} ${script} --root ${root}  (and fix the error it prints)`,
  }]
}

export function runDoctor(): DoctorResult {
  const { platform, arch, release } = getPlatformInfo()
  const dependencies = checkDependencies()
  const datacore = checkDatacore()

  const missingRequired = dependencies.some(d => d.required && !d.installed)
  const missingRecommended = dependencies.some(d => !d.required && !d.installed)

  const ledger = checkLedger()
  const install = checkInstall()

  let status: DoctorResult['status'] = 'ready'
  if (missingRequired) status = 'missing_required'
  else if (missingRecommended) status = 'missing_recommended'
  // A broken chain outranks a missing optional dependency: it is the one
  // condition here that makes the installation's own history untrustworthy.
  if (ledger.some((c) => c.ok === false)) status = 'ledger_degraded'

  const py = findPython(resolveDataDir())

  return {
    platform: `${platform} (${release})`,
    arch,
    home: homeDir(),
    dataDir: resolveDataDir(),
    python: { path: py },
    datacoreExists: datacore.exists,
    dependencies,
    status,
    mcpConfig: checkMcpConfig(),
    codePermissions: checkCodePermissions(),
    ledger,
    install,
  }
}
