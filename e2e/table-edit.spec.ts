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
  const cell = win.locator('.cm-lp-table td', { hasText: '1.A IMDb' })
  // off the link (right edge of the cell) the click starts editing and shows the raw Markdown
  const box = (await cell.boundingBox())!
  await cell.click({ position: { x: box.width - 3, y: box.height / 2 } })
  await expect(win.locator('.cm-lp-table td:focus')).toHaveText('[[1.A IMDb]]')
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

test('table cells render their links and a click follows them', async () => {
  env = makeEnv({ 'Sim.md': NOTE, '1.A IMDb.md': 'film page\n' })
  const { app, win } = await launch(env)
  await win.locator('.tree-item-self', { hasText: 'Sim' }).click()
  await expect(win.locator('.cm-lp-table a.internal-link', { hasText: '1.A IMDb' })).toBeVisible()
  await expect(win.locator('.cm-lp-table a.is-unresolved', { hasText: '1.D ATP Ranking' })).toBeVisible()
  await expect(win.locator('.cm-lp-table')).not.toContainText('[[')
  await win.locator('.cm-lp-table a', { hasText: '1.A IMDb' }).click()
  await expect(win.locator('.cm-content')).toContainText('film page')
  await app.close()
})

test('Tab moves between table cells', async () => {
  env = makeEnv({ 'T.md': '# T\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nend\n' })
  const { app, win } = await launch(env)
  await win.locator('.tree-item-self', { hasText: 'T' }).click()
  await win.locator('.cm-lp-table td', { hasText: '1' }).click()
  await win.keyboard.press('Tab')
  await expect(win.locator('.cm-lp-table td:focus')).toHaveText('2')
  await win.keyboard.press('Shift+Tab')
  await expect(win.locator('.cm-lp-table td:focus')).toHaveText('1')
  await app.close()
})

test('formatting hotkeys in a table cell leave the rest of the note alone', async () => {
  env = makeEnv({ 'T.md': '# T\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nend\n' })
  const { app, win } = await launch(env)
  await win.locator('.tree-item-self', { hasText: 'T' }).click()
  await win.locator('.cm-lp-table td', { hasText: '2' }).click()
  await win.keyboard.press('Meta+D')
  await win.keyboard.press('Meta+B')
  await win.keyboard.type('x')
  await expect(win.locator('.cm-lp-table td:focus')).toContainText('x')
  await expect.poll(() => fs.readFileSync(path.join(env.vault, 'T.md'), 'utf8'), { timeout: 5000 }).toBe('# T\n\n| a | b |\n| --- | --- |\n| 1 | 2x |\n\nend\n')
  await app.close()
})

test('an empty wiki link does not switch Live Preview off', async () => {
  env = makeEnv({ 'E.md': 'first [[]] here\n\nsecond [[Other]] link\n', 'Other.md': 'o\n' })
  const { app, win } = await launch(env)
  win.on('console', (m) => m.type() === 'error' && expect(m.text()).not.toContain('Mark decorations may not be empty'))
  await win.locator('.tree-item-self[data-path="E.md"]').click()
  await win.locator('.cm-line', { hasText: 'second' }).click()
  await expect(win.locator('.cm-line', { hasText: 'first' })).toContainText('[[]]')
  await win.locator('.cm-line', { hasText: 'first' }).click()
  await expect(win.locator('.cm-lp-link', { hasText: 'Other' })).toBeVisible()
  await app.close()
})

test('a click inside rendered cell text puts the caret on that character; typing at the start keeps the frontmatter', async () => {
  env = makeEnv({ 'Sim.md': NOTE.replace('| 2 | JS: diario |', '| 2 | **JS**: diario |') })
  const { app, win } = await launch(env)
  await win.locator('.tree-item-self', { hasText: 'Sim' }).click()
  // first open: the caret is at 0 with the properties block after it; typing goes below the block, never before ---
  await expect(win.locator('.cm-lp-props')).toBeVisible()
  await win.locator('.cm-content').focus()
  await win.keyboard.type('X')
  await expect.poll(() => fs.readFileSync(path.join(env.vault, 'Sim.md'), 'utf8'), { timeout: 5000 }).toMatch(/^---\ntipo: esame\ntags: \[es1, es2\]\n---\nX\n/)
  // click between "dia" and "rio" in the rendered cell "JS: diario" (bold markers hidden)
  const cell = win.locator('.cm-lp-table td', { hasText: 'JS: diario' })
  const at = await cell.evaluate((td) => {
    const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT)
    let n: Node | null
    while ((n = walker.nextNode())) {
      const i = n.textContent!.indexOf('rio')
      if (i < 0) continue
      const r = document.createRange()
      r.setStart(n, i)
      r.setEnd(n, i + 1)
      const b = r.getBoundingClientRect()
      return { x: b.left + 1, y: b.top + b.height / 2 }
    }
    return null
  })
  await win.mouse.click(at!.x, at!.y)
  await expect(win.locator('.cm-lp-table td:focus')).toHaveText('**JS**: diario')
  await win.keyboard.type('_')
  await expect(win.locator('.cm-lp-table td:focus')).toHaveText('**JS**: dia_rio')
  await app.close()
})
