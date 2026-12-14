// Live-preview table cells: typing must keep focus in the cell and reach the file.
import { test, expect } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { makeEnv, launch, cleanup, type Env } from './helpers'

let env: Env
test.afterEach(() => cleanup(env))

const NOTE = `---
tipo: esame
tags: [es1, es2]
---

# Simulazione

## Esercizi

| Es. | Cosa chiede | Pagina |
|---|---|---|
| 1 | HTML e CSS | [[1.A IMDb]] |
| 2 | JS: diario | [[2.E Diario di viaggio]] |
| 3 | CSS flexbox | [[1.D ATP Ranking]] |

Qui il testo dopo la tabella.
`

test('editing a table cell keeps focus through every keystroke', async () => {
  env = makeEnv({ 'Sim.md': NOTE, '1.A IMDb.md': 'film\n', '2.E Diario di viaggio.md': 'x\n', '1.D ATP Ranking.md': 'y\n' })
  const { app, win } = await launch(env)
  await win.locator('.tree-item-self', { hasText: 'Sim' }).click()
  const cell = win.locator('.cm-lp-table td', { hasText: '[[1.A IMDb]]' })
  await cell.click()
  // caret at the very end of the cell (End only reaches the end of a wrapped visual line)
  await win.evaluate(() => getSelection()!.selectAllChildren(document.activeElement!))
  await win.keyboard.press('ArrowRight')
  // delete "IMDb]]" one key at a time, with pauses so saves and index updates land in between
  for (let i = 0; i < 6; i++) {
    await win.keyboard.press('Backspace')
    await win.waitForTimeout(150)
    await expect(win.locator('.cm-lp-table td:focus')).toHaveCount(1)
  }
  await win.keyboard.type('Film]]', { delay: 120 })
  await expect(win.locator('.cm-lp-table td:focus')).toHaveText('[[1.A Film]]')
  await win.waitForTimeout(1500) // autosave + backlink refresh
  await win.keyboard.type('!')
  await expect(win.locator('.cm-lp-table td:focus')).toHaveText('[[1.A Film]]!')
  await expect.poll(() => fs.readFileSync(path.join(env.vault, 'Sim.md'), 'utf8'), { timeout: 5000 }).toContain('| 1 | HTML e CSS | [[1.A Film]]! |')
  await app.close()
})
