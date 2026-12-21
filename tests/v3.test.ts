/**
 * v3.0 guarantees: Node >= 22.13 refusal gate, v3 module script paths,
 * public roadmap module catalog entry, and taskledger doctor support.
 */

import { describe, it, expect, beforeAll, afterAll } from 'bun:test'
import { existsSync, readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { NODE_MIN_VERSION, nodeMeetsMin, runDoctor } from '../src/lib/dependency'
import { bootstrapFreshInstallState } from '../src/lib/init'
import { AVAILABLE_MODULES } from '../src/lib/module'
import { findPython } from '../src/lib/python'
import { createSpace } from '../src/lib/space'
import { VERSION } from '../src/version'

const pkg = JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf-8'))

describe('v3 Node.js >= 22.13 requirement', () => {
  it('declares 3.0.1 and engines.node >=22.13', () => {
    expect(VERSION).toBe('3.0.1')
    expect(NODE_MIN_VERSION).toBe('22.13')
    expect(pkg.engines.node).toBe('>=22.13')
  })

  it('nodeMeetsMin accepts >= 22.13 and refuses older versions', () => {
    expect(nodeMeetsMin(undefined)).toBe(false)
    expect(nodeMeetsMin('')).toBe(false)
    expect(nodeMeetsMin('v18.20.0')).toBe(false)
    expect(nodeMeetsMin('20.19.0')).toBe(false)
    expect(nodeMeetsMin('v22')).toBe(false)
    expect(nodeMeetsMin('v22.12.9')).toBe(false)
    expect(nodeMeetsMin('v22.13.0')).toBe(true)
    expect(nodeMeetsMin('22.13.0-rc.1')).toBe(true)
    expect(nodeMeetsMin('v22.14.0')).toBe(true)
    expect(nodeMeetsMin('v24.22.1')).toBe(true)
  })

  it('install.sh enforces 22.13 rather than 20', () => {
    const sh = readFileSync(join(import.meta.dir, '..', 'install.sh'), 'utf-8')
    expect(sh).toContain('MIN_NODE_MAJOR=22')
    expect(sh).toContain('MIN_NODE_MINOR=13')
    expect(sh).not.toContain('MIN_NODE=20')
  })
})

describe('v3 script paths and module catalog', () => {
  it('init.ts wires v3 datacortex recall hook and zettel_db paths', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'src', 'lib', 'init.ts'), 'utf-8')
    expect(src).toContain('.datacore/modules/datacortex/lib/hooks/plur_inject_wrapper.py')
    expect(src).not.toContain('.datacore/lib/hooks/plur_inject_wrapper.py')
    expect(src).toContain("join(DATACORE_DIR, 'modules', 'datacortex', 'lib', 'zettel_db.py')")
  })

  it('catalog includes gtd as core, extracted v3 public modules, roadmap, and excludes retired health module', () => {
    const gtd = AVAILABLE_MODULES.find((m) => m.name === 'gtd')
    expect(gtd).toBeDefined()
    expect(gtd?.repo).toBe('https://github.com/datacore-one/datacore-gtd')
    expect(gtd?.core).toBe(true)
    expect(gtd?.private).toBeUndefined()

    for (const extracted of ['research', 'github', 'goals', 'decisions', 'outbox', 'analytics', 'tab-capture', 'voice-terminal', 'whatsapp']) {
      const mod = AVAILABLE_MODULES.find((m) => m.name === extracted)
      expect(mod).toBeDefined()
      expect(mod?.repo).toBe(`https://github.com/datacore-one/datacore-${extracted}`)
      expect(mod?.private).toBeUndefined()
    }

    const roadmap = AVAILABLE_MODULES.find((m) => m.name === 'roadmap')
    expect(roadmap).toBeDefined()
    expect(roadmap?.repo).toBe('https://github.com/datacore-one/datacore-roadmap')
    expect(roadmap?.core).toBe(false)
    expect(roadmap?.private).toBeUndefined()
    expect(AVAILABLE_MODULES.find((m) => m.name === 'health')).toBeUndefined()
  })

  it('init.ts no longer advertises dropped app.html', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'src', 'lib', 'init.ts'), 'utf-8')
    expect(src).not.toContain('datacore.one/app.html')
  })
})

describe('v3.0.1 fresh-install bootstrap and space scaffolding', () => {
  it('createSpace writes nested quoted space.type config and ledger directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'datacore-space-v3-'))
    const prev = process.env.DATACORE_ROOT
    process.env.DATACORE_ROOT = root
    try {
      const sp = createSpace('personal', 'personal')
      expect(existsSync(join(sp.path, 'ledger'))).toBe(true)
      const cfg = readFileSync(join(sp.path, '.datacore', 'config.yaml'), 'utf-8')
      expect(cfg).toContain('space:\n  name: "personal"\n  type: "personal"')

      // Numeric/boolean-like team names stay YAML strings
      const numSp = createSpace('2026', 'team')
      expect(readFileSync(join(numSp.path, '.datacore', 'config.yaml'), 'utf-8')).toContain('name: "2026"')
    } finally {
      if (prev === undefined) delete process.env.DATACORE_ROOT
      else process.env.DATACORE_ROOT = prev
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('bootstrapFreshInstallState populates quoted YAML state and never overwrites existing files', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'datacore-boot-v3-'))
    const home = join(tmp, 'home')
    const data = join(tmp, 'Data')
    mkdirSync(join(data, '.datacore'), { recursive: true })
    mkdirSync(join(data, '0-personal'), { recursive: true })
    const prevActor = process.env.DATACORE_ACTOR
    const prevIdFile = process.env.DATACORE_IDENTITY_FILE
    delete process.env.DATACORE_ACTOR
    delete process.env.DATACORE_IDENTITY_FILE
    try {
      bootstrapFreshInstallState(data, { name: 'Alice\nExample', email: 'alice@example.com' }, home)
      expect(readFileSync(join(home, '.datacore', 'identity.env'), 'utf-8')).toBe('DATACORE_ACTOR=alice\n')
      const principals = readFileSync(join(data, '.datacore', 'registry', 'principals.yaml'), 'utf-8')
      expect(principals).toContain('  "alice":\n')
      expect(principals).toContain('display: "Alice Example"')
      expect(principals).toContain('writes_as: ["alice"]')
      expect(principals).toContain('email_sha256:')
      expect(existsSync(join(data, '0-personal', 'ledger'))).toBe(true)
      expect(readFileSync(join(data, '0-personal', '.datacore', 'config.yaml'), 'utf-8')).toContain('type: "personal"')
      expect(readFileSync(join(data, '.datacore', 'lib', 'jobs', 'manifest.local.yaml'), 'utf-8')).toContain('jobs: []')

      // Existing config.yaml and identity.env are preserved (never clobbered)
      writeFileSync(join(data, '0-personal', '.datacore', 'config.yaml'), 'custom_key: keep-me\n')
      writeFileSync(join(home, '.datacore', 'identity.env'), 'OTHER_VAR=1\n')
      bootstrapFreshInstallState(data, { name: 'Bob Example' }, home)
      expect(readFileSync(join(data, '0-personal', '.datacore', 'config.yaml'), 'utf-8')).toBe('custom_key: keep-me\n')
      expect(readFileSync(join(home, '.datacore', 'identity.env'), 'utf-8')).toBe('OTHER_VAR=1\nDATACORE_ACTOR=bob\n')

      // Placeholder shapes and -run-YYYY-MM-DD writer suffixes are handled cleanly
      const tmp2 = join(tmp, 'run2')
      mkdirSync(join(tmp2, '.datacore'), { recursive: true })
      writeFileSync(join(home, '.datacore', 'identity.env'), 'DATACORE_ACTOR="<your-name>"\n')
      bootstrapFreshInstallState(tmp2, { name: 'Placeholder' }, home)
      expect(existsSync(join(tmp2, '.datacore', 'registry', 'principals.yaml'))).toBe(false)

      writeFileSync(join(home, '.datacore', 'identity.env'), 'DATACORE_ACTOR=" miles-run-2026-12-21 "\n')
      bootstrapFreshInstallState(tmp2, { name: 'Miles' }, home)
      const p2 = readFileSync(join(tmp2, '.datacore', 'registry', 'principals.yaml'), 'utf-8')
      expect(p2).toContain('  "miles":\n')
      expect(p2).toContain('writes_as: ["miles-run-2026-12-21"]')
    } finally {
      if (prevActor !== undefined) process.env.DATACORE_ACTOR = prevActor
      if (prevIdFile !== undefined) process.env.DATACORE_IDENTITY_FILE = prevIdFile
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('marks private repos (including slides) as private and never core', () => {
    for (const priv of ['slides', 'nightshift', 'ventures', 'telegram']) {
      const mod = AVAILABLE_MODULES.find((m) => m.name === priv)
      expect(mod?.private).toBe(true)
      expect(mod?.core).toBe(false)
    }
  })
})

describe('doctor supports v3 taskledger', () => {
  let fixture: string
  let prevRoot: string | undefined

  beforeAll(() => {
    prevRoot = process.env.DATACORE_ROOT
    fixture = mkdtempSync(join(tmpdir(), 'datacore-v3-doctor-'))
    mkdirSync(join(fixture, '.datacore', 'lib'), { recursive: true })
    mkdirSync(join(fixture, '0-personal', 'ledger'), { recursive: true })
    process.env.DATACORE_ROOT = fixture
  })

  afterAll(() => {
    if (prevRoot === undefined) delete process.env.DATACORE_ROOT
    else process.env.DATACORE_ROOT = prevRoot
    rmSync(fixture, { recursive: true, force: true })
  })

  it('reports verified chains when taskledger.py check exits 0', () => {
    writeFileSync(join(fixture, '.datacore', 'lib', 'taskledger.py'), 'import sys\nprint("ok")\nsys.exit(0)\n')
    const r = runDoctor()
    if (findPython() === null) return
    expect(r.ledger?.find((c) => c.name === 'chains')?.ok).toBe(true)
    expect(r.ledger?.find((c) => c.name === 'transport')?.ok).toBe(true)
    expect(r.status).not.toBe('ledger_degraded')
  }, 30000)

  it('flags ledger_degraded when taskledger.py check exits non-zero', () => {
    writeFileSync(join(fixture, '.datacore', 'lib', 'taskledger.py'), 'import sys\nprint("bad hash")\nsys.exit(1)\n')
    const r = runDoctor()
    if (findPython() === null) return
    expect(r.ledger?.find((c) => c.name === 'chains')?.ok).toBe(false)
    expect(r.status).toBe('ledger_degraded')
  }, 30000)
})
