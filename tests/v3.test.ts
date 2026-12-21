/**
 * v3.0 guarantees: Node >= 22.13 refusal gate, v3 module script paths,
 * public roadmap module catalog entry, and taskledger doctor support.
 */

import { describe, it, expect, beforeAll, afterAll } from 'bun:test'
import { readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { NODE_MIN_VERSION, nodeMeetsMin, runDoctor } from '../src/lib/dependency'
import { AVAILABLE_MODULES } from '../src/lib/module'
import { findPython } from '../src/lib/python'
import { VERSION } from '../src/version'

const pkg = JSON.parse(readFileSync(join(import.meta.dir, '..', 'package.json'), 'utf-8'))

describe('v3 Node.js >= 22.13 requirement', () => {
  it('declares 3.0.0 and engines.node >=22.13', () => {
    expect(VERSION).toBe('3.0.0')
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

  it('catalog includes public roadmap module and excludes retired health module', () => {
    const roadmap = AVAILABLE_MODULES.find((m) => m.name === 'roadmap')
    expect(roadmap).toBeDefined()
    expect(roadmap?.repo).toBe('https://github.com/datacore-one/datacore-roadmap')
    expect(roadmap?.core).toBe(false)
    expect(roadmap?.private).toBeUndefined()
    expect(AVAILABLE_MODULES.find((m) => m.name === 'health')).toBeUndefined()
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
