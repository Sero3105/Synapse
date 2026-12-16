import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openQuick } from '../src/main/session'

let tmp: string
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('openQuick', () => {
  it('lists only the folder itself and writes nothing into it', async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'synapse-quick-')))
    fs.mkdirSync(path.join(tmp, 'sub'))
    fs.writeFileSync(path.join(tmp, 'note.md'), 'hi')
    fs.writeFileSync(path.join(tmp, 'sub', 'deep.md'), 'deep')
    const q = openQuick(tmp, async () => {})
    expect(q.quick).toBe(true)
    expect((await q.vault.list()).map((f) => f.path)).toEqual(['note.md'])
    await q.store.update({ editor: { readableLineLength: false } })
    await q.store.saveWorkspace({ tabs: [] })
    await q.vault.write('note.md', 'changed')
    expect(fs.readFileSync(path.join(tmp, 'note.md'), 'utf8')).toBe('changed')
    expect(fs.existsSync(path.join(tmp, '.synapse'))).toBe(false)
    expect(q.store.readWorkspace()).toBeNull()
  })
})
