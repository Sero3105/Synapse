// Live Preview for the CodeMirror editor: Markdown syntax is hidden except on the lines holding
// a cursor, and tables outside the cursor render as editable grids. The document text is
// never changed by rendering; every edit made through a widget is a normal (undoable) transaction.
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view'
import { EditorState, Facet, Range, StateEffect, StateField } from '@codemirror/state'
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'
import { parseTable, formatTable, insertColumn, deleteColumn, type Table } from '../shared/table'
import { fileUrl } from './api'
import { model, IMAGE_EXT } from './model'
import { t } from '../shared/i18n'
import { renderTex, INLINE_MATH, BLOCK_MATH } from './math'
import { renderInlineMarkdown, followAnchor, propertiesHtml } from './components/Reading'
import { parseProperties, type Property } from '../shared/properties'

const hide = Decoration.replace({})
const tagMark = Decoration.mark({ class: 'cm-lp-tag' })
/** Same rule as the reading view: # after a space, comma or parenthesis, at least one letter. */
const TAG = /(^|[\s(,])(#[\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu

class BulletWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-lp-bullet'
    s.textContent = '•'
    return s
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super()
  }
  eq(o: CheckboxWidget) {
    return o.checked === this.checked
  }
  toDOM(view: EditorView) {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.className = 'cm-lp-checkbox'
    box.checked = this.checked
    box.setAttribute('aria-label', t('lp.task'))
    box.addEventListener('mousedown', (e) => {
      e.preventDefault()
      const pos = view.posAtDOM(box)
      const mark = view.state.sliceDoc(pos, pos + 3)
      if (/^\[[ xX]\]$/.test(mark)) view.dispatch({ changes: { from: pos, to: pos + 3, insert: this.checked ? '[ ]' : '[x]' } })
    })
    return box
  }
  ignoreEvent() {
    return true
  }
}

class RuleWidget extends WidgetType {
  eq() {
    return true
  }
  toDOM() {
    const s = document.createElement('span')
    s.className = 'cm-lp-hr'
    return s
  }
}

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string) {
    super()
  }
  eq(o: ImageWidget) {
    return o.src === this.src
  }
  toDOM() {
    const img = document.createElement('img')
    img.className = 'cm-lp-image'
    img.src = this.src
    img.alt = this.alt
    return img
  }
}

class MathWidget extends WidgetType {
  constructor(readonly tex: string, readonly display: boolean) {
    super()
  }
  eq(o: MathWidget) {
    return o.tex === this.tex && o.display === this.display
  }
  toDOM() {
    const el = document.createElement(this.display ? 'div' : 'span')
    el.className = this.display ? 'cm-lp-math-block' : 'cm-lp-math'
    el.innerHTML = renderTex(this.tex, this.display)
    return el
  }
  // let clicks through so the editor moves the cursor here and shows the source
  ignoreEvent() {
    return false
  }
}

const CODE_NODES = /^(FencedCode|CodeBlock|InlineCode|CodeText)$/
function inCodeAt(state: EditorState, pos: number) {
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) if (CODE_NODES.test(n.name)) return true
  return false
}

/** `$$...$$` blocks outside code, as [from, to, tex] covering whole lines. Cached per syntax tree, which is
 *  new on every edit but shared by all transactions that only move the cursor. */
const mathCache = new WeakMap<object, [number, number, string][]>()
function mathBlocks(state: EditorState): [number, number, string][] {
  const tree = syntaxTree(state)
  let out = mathCache.get(tree)
  if (!out) mathCache.set(tree, (out = findMathBlocks(state)))
  return out
}
function findMathBlocks(state: EditorState): [number, number, string][] {
  const text = state.doc.toString()
  if (!text.includes('$$')) return []
  const out: [number, number, string][] = []
  for (const m of text.matchAll(BLOCK_MATH)) if (!inCodeAt(state, m.index! + m[0].indexOf('$'))) out.push([m.index!, m.index! + m[0].length, m[1].trim()])
  return out
}

/** Lines holding a cursor (the moving end of each selection); empty when the editor is not focused. Only the head
 *  counts: revealing every line a selection spans reflowed the whole block while it was being selected. */
function activeLines(view: EditorView): Set<number> {
  const out = new Set<number>()
  if (!view.hasFocus) return out
  for (const r of view.state.selection.ranges) out.add(view.state.doc.lineAt(r.head).number)
  return out
}

function imageSrc(target: string, notePath: string): string | null {
  if (/^https?:\/\//i.test(target)) return target
  let decoded = target
  try {
    decoded = decodeURI(target)
  } catch { /* keep */ }
  const resolved = model.index.resolve(decoded.split('#')[0], notePath)
  return resolved && IMAGE_EXT.test(resolved) ? fileUrl(resolved) : null
}

function buildDecorations(view: EditorView, notePath: string, active = activeLines(view)): DecorationSet {
  const { state } = view
  const isActive = (pos: number) => active.has(state.doc.lineAt(pos).number)
  const spanActive = (from: number, to: number) => {
    for (let n = state.doc.lineAt(from).number; n <= state.doc.lineAt(to).number; n++) if (active.has(n)) return true
    return false
  }
  const decos: Range<Decoration>[] = []
  const codeRanges: [number, number][] = []
  const blocks = mathBlocks(state)
  const mathRanges: [number, number][] = blocks.map(([a, b]) => [a, b])
  const inMath = (pos: number) => mathRanges.some(([a, b]) => pos >= a && pos < b)

  for (const { from, to } of view.visibleRanges) {
    // $inline$ math on lines without the cursor; block math is rendered by `liveMath`
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos)
      if (!active.has(line.number) && line.text.includes('$') && !inMath(line.from)) {
        for (const m of line.text.matchAll(INLINE_MATH)) {
          const start = line.from + m.index!
          if (inCodeAt(state, start)) continue
          const end = start + m[0].length
          mathRanges.push([start, end])
          decos.push(Decoration.replace({ widget: new MathWidget(m[1], false) }).range(start, end))
        }
      }
      pos = line.to + 1
    }

    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const n = node.node
        switch (node.name) {
          case 'FencedCode': {
            codeRanges.push([node.from, node.to])
            const first = state.doc.lineAt(node.from).number
            const last = state.doc.lineAt(node.to).number
            for (let l = first; l <= last; l++) {
              const line = state.doc.line(l)
              const cls = 'cm-lp-codeblock' + (l === first ? ' is-first' : '') + (l === last ? ' is-last' : '')
              decos.push(Decoration.line({ class: cls }).range(line.from))
            }
            if (!spanActive(node.from, node.to)) {
              for (let c = n.firstChild; c; c = c.nextSibling) if (c.name === 'CodeMark' || c.name === 'CodeInfo') decos.push(hide.range(c.from, c.to))
            }
            return false
          }
          case 'InlineCode':
            codeRanges.push([node.from, node.to])
            if (!isActive(node.from)) for (let c = n.firstChild; c; c = c.nextSibling) if (c.name === 'CodeMark') decos.push(hide.range(c.from, c.to))
            return false
          case 'HeaderMark': {
            if (n.parent?.name.startsWith('ATXHeading') && !isActive(node.from)) {
              const end = state.sliceDoc(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to
              decos.push(hide.range(node.from, end))
            }
            return
          }
          case 'EmphasisMark':
          case 'StrikethroughMark':
            if (!isActive(node.from) && !inMath(node.from)) decos.push(hide.range(node.from, node.to))
            return
          case 'QuoteMark':
            if (!isActive(node.from)) {
              const end = state.sliceDoc(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to
              decos.push(hide.range(node.from, end))
            }
            decos.push(Decoration.line({ class: 'cm-lp-quote' }).range(state.doc.lineAt(node.from).from))
            return
          case 'HorizontalRule':
            if (!isActive(node.from)) decos.push(Decoration.replace({ widget: new RuleWidget() }).range(node.from, node.to))
            return
          case 'ListMark': {
            if (isActive(node.from)) return
            const task = n.nextSibling?.name === 'Task' ? n.nextSibling.firstChild : null
            if (task?.name === 'TaskMarker') {
              // "- [ ] " -> checkbox only
              decos.push(hide.range(node.from, task.from))
              const checked = /x/i.test(state.sliceDoc(task.from, task.to))
              decos.push(Decoration.replace({ widget: new CheckboxWidget(checked) }).range(task.from, task.to))
              if (checked) {
                const line = state.doc.lineAt(node.from)
                if (task.to < line.to) decos.push(Decoration.mark({ class: 'cm-lp-done' }).range(task.to, line.to))
              }
            } else if (/^[-*+]$/.test(state.sliceDoc(node.from, node.to))) {
              decos.push(Decoration.replace({ widget: new BulletWidget() }).range(node.from, node.to))
            }
            return
          }
          case 'Link':
          case 'Image':
            linkDecorations(n, node.name === 'Image', state, isActive(node.from), notePath, decos)
            return false
        }
      },
    })

    // Wiki links and ==highlights== are not part of the Markdown grammar: match them per line.
    const inCode = (pos: number) => codeRanges.some(([a, b]) => pos >= a && pos < b)
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos)
      if (!active.has(line.number) && !inMath(line.from)) {
        const wiki = /(!?)\[\[([^[\]\n|#]*)(#[^[\]\n|]*)?(\|[^[\]\n]*)?\]\]/g
        let m: RegExpExecArray | null
        while ((m = wiki.exec(line.text))) {
          const start = line.from + m.index
          if (inCode(start)) continue
          const end = start + m[0].length
          if (m[1]) {
            const src = IMAGE_EXT.test(m[2]) ? imageSrc(m[2], notePath) : null
            if (src) {
              decos.push(Decoration.replace({ widget: new ImageWidget(src, m[2]) }).range(start, end))
              continue
            }
          }
          const labelFrom = m[4] ? end - 2 - (m[4].length - 1) : start + 2 + m[1].length
          if (labelFrom >= end - 2) continue // [[]] or [[Note|]]: nothing to show, keep the source (an empty mark throws)
          decos.push(hide.range(start, labelFrom))
          decos.push(Decoration.mark({ class: 'cm-lp-link' }).range(labelFrom, end - 2))
          decos.push(hide.range(end - 2, end))
        }
        const hl = /==([^=\n]+)==/g
        while ((m = hl.exec(line.text))) {
          const start = line.from + m.index
          if (inCode(start)) continue
          const end = start + m[0].length
          decos.push(hide.range(start, start + 2), Decoration.mark({ class: 'cm-lp-highlight' }).range(start + 2, end - 2), hide.range(end - 2, end))
        }
      }
      // #tags look like tags on every line (nothing is hidden, so the cursor line keeps them too)
      if (line.text.includes('#') && !inMath(line.from)) {
        for (const m of line.text.matchAll(TAG)) {
          if (m[1] === '(' && line.text[m.index! - 1] === ']') continue // [text](#anchor) is a link, not a tag
          const start = line.from + m.index! + m[1].length
          if (!inCode(start)) decos.push(tagMark.range(start, start + m[2].length))
        }
      }
      pos = line.to + 1
    }
  }
  return Decoration.set(decos, true)
}

function linkDecorations(n: SyntaxNode, image: boolean, state: EditorState, active: boolean, notePath: string, decos: Range<Decoration>[]) {
  if (active) return
  const marks: SyntaxNode[] = []
  let url: SyntaxNode | null = null
  for (let c = n.firstChild; c; c = c.nextSibling) {
    if (c.name === 'LinkMark') marks.push(c)
    if (c.name === 'URL') url = c
  }
  // [text](url): marks are "[" "]" "(" ")" (images start with "![")
  if (marks.length < 4 || !url) return
  const textFrom = marks[0].to
  const textTo = marks[1].from
  if (image) {
    const src = imageSrc(state.sliceDoc(url.from, url.to), notePath)
    if (src) decos.push(Decoration.replace({ widget: new ImageWidget(src, state.sliceDoc(textFrom, textTo)) }).range(n.from, n.to))
    return
  }
  decos.push(hide.range(n.from, textFrom))
  if (textTo > textFrom) decos.push(Decoration.mark({ class: 'cm-lp-link' }).range(textFrom, textTo))
  decos.push(hide.range(textTo, n.to))
}

const dragEnded = StateEffect.define<null>()

export function livePreview(notePath: string) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      /** Lines revealed when a mouse selection started: kept until the button is released, so the text under the
       *  pointer does not reflow (and the selection jump) as lines show and hide their Markdown mid-drag. */
      frozen: Set<number> | null = null
      constructor(readonly view: EditorView) {
        this.decorations = buildDecorations(view, notePath)
        window.addEventListener('mouseup', this.release)
      }
      release = () => {
        if (!this.frozen) return
        this.frozen = null
        this.view.dispatch({ effects: dragEnded.of(null) })
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || syntaxTree(u.state) !== syntaxTree(u.startState) || u.transactions.some((t) => t.effects.some((e) => e.is(dragEnded))))
          this.decorations = buildDecorations(u.view, notePath, this.frozen ?? undefined)
      }
      destroy() {
        window.removeEventListener('mouseup', this.release)
      }
    },
    {
      decorations: (v) => v.decorations,
      eventHandlers: {
        // runs before CodeMirror moves the selection, so these are the lines revealed before the click
        mousedown(e) {
          if (e.button === 0) this.frozen = activeLines(this.view)
        },
      },
    },
  )
}

// ---------- tables ----------

/** Markdown each table grid currently shows. It lives with the DOM, not the widget: CodeMirror swaps
 *  in a fresh widget after every edit, and the grid must recognise its own text to keep cell focus. */
const gridText = new WeakMap<HTMLElement, { text: string }>()

/** Character offset inside `el`'s text at a point on screen, or null. */
function textOffsetAt(el: HTMLElement, x: number, y: number): number | null {
  const r = document.caretRangeFromPoint?.(x, y)
  if (!r || !el.contains(r.startContainer)) return null
  const before = document.createRange()
  before.setStart(el, 0)
  before.setEnd(r.startContainer, r.startOffset)
  return before.toString().length
}

/** The offset in Markdown `raw` of the character at `shownAt` in its rendered text `shown`: walk both, letting the
 *  raw text skip what rendering hides (brackets, link targets, emphasis marks). */
export function rawOffset(raw: string, shown: string, shownAt: number): number {
  let j = 0
  for (let i = 0; i < shownAt && i < shown.length; i++) {
    const k = raw.indexOf(shown[i], j)
    if (k < 0) return raw.length
    j = k + 1
  }
  // past what is shown at the click: step over hidden markup that closes here ("]]", "**")
  while (j < raw.length && shownAt >= shown.length && /[\]*_`~=]/.test(raw[j])) j++
  return j
}

/** Path of the note in this editor, so table cells can resolve and follow their links. */
export const editorNotePath = Facet.define<string, string>({ combine: (v) => v[0] ?? '' })

class TableWidget extends WidgetType {
  constructor(readonly text: string) {
    super()
  }

  eq(other: TableWidget) {
    return other.text === this.text
  }

  /** Keep the DOM (and the focused cell) when the new text is what the grid itself just wrote. */
  updateDOM(dom: HTMLElement) {
    return gridText.get(dom)?.text === this.text
  }

  toDOM(view: EditorView) {
    let delimiter = [...parseTable(this.text)!.delimiter]
    let activeCol = 0
    const wrap = document.createElement('div')
    wrap.className = 'cm-lp-table'
    const grid = document.createElement('table')
    const source = view.state.facet(editorNotePath)
    const raw = (td: HTMLElement) => td.dataset.raw ?? ''
    const readTable = (): Table => {
      const read = (tr: HTMLTableRowElement) => [...tr.cells].map(raw)
      const rows = [...grid.rows]
      return { header: read(rows[0]), delimiter, rows: rows.slice(1).map(read) }
    }
    // a cell shows rendered Markdown (links, tags, emphasis) unless it is being edited
    const show = (td: HTMLElement) => {
      const html = renderInlineMarkdown(raw(td), source)
      if (/<[a-z]/.test(html)) td.innerHTML = html
      else td.textContent = raw(td)
      td.classList.toggle('is-rendered', /<[a-z]/.test(html))
    }
    // where a click landed in the rendered text, so the raw text gets its caret at the same character
    let clickedAt: number | null = null
    const edit = (td: HTMLElement) => {
      if (!td.classList.contains('is-rendered')) return
      const at = clickedAt === null ? raw(td).length : rawOffset(raw(td), td.textContent ?? '', clickedAt)
      clickedAt = null
      td.textContent = raw(td)
      td.classList.remove('is-rendered')
      getSelection()?.setPosition(td.firstChild ?? td, at)
    }
    const shown = { text: this.text }
    gridText.set(wrap, shown)
    const commit = () => {
      const next = formatTable(readTable())
      if (next === shown.text) return
      const from = view.posAtDOM(wrap)
      const old = shown.text
      shown.text = next
      view.dispatch({ changes: { from, to: from + old.length, insert: next } })
    }
    const cells = () => [...grid.querySelectorAll<HTMLElement>('th, td')]
    const addRow = (values: string[], header: boolean) => {
      const tr = grid.insertRow()
      values.forEach((value, i) => {
        const td = document.createElement(header ? 'th' : 'td')
        td.dataset.raw = value
        td.contentEditable = 'plaintext-only'
        td.spellcheck = false
        const align = delimiter[i]
        if (align?.endsWith(':')) td.style.textAlign = align.startsWith(':') ? 'center' : 'right'
        show(td)
        td.addEventListener('mousedown', (e) => {
          // a plain click on a rendered link follows it, like links elsewhere in Live Preview
          if (e.button !== 0 || document.activeElement === td) return
          const a = (e.target as HTMLElement).closest('a')
          if (!a) {
            // focus by hand: the browser would place the caret by hit-testing the raw text that replaces the rendered one
            if (!td.classList.contains('is-rendered')) return
            e.preventDefault()
            clickedAt = textOffsetAt(td, e.clientX, e.clientY)
            td.focus()
            return
          }
          e.preventDefault()
          followAnchor(a, source, e.metaKey || e.ctrlKey)
        })
        td.addEventListener('input', () => {
          td.dataset.raw = td.textContent ?? ''
          commit()
        })
        td.addEventListener('focus', () => {
          activeCol = td.cellIndex
          edit(td)
        })
        // switching to another app keeps the cell as it is being edited, so coming back changes nothing
        td.addEventListener('blur', () => document.hasFocus() && show(td))
        td.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            const below = grid.rows[tr.rowIndex + 1]?.cells[i] as HTMLElement | undefined
            ;(below ?? td).focus()
          } else if (e.key === 'Tab') {
            const all = cells()
            const next = all[all.indexOf(td) + (e.shiftKey ? -1 : 1)]
            if (!next) return
            e.preventDefault()
            next.focus()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            view.focus()
          }
        })
        tr.appendChild(td)
      })
    }
    const render = (t: Table) => {
      delimiter = [...t.delimiter]
      grid.replaceChildren()
      addRow(t.header, true)
      t.rows.forEach((r) => addRow(r, false))
    }
    render(parseTable(this.text)!)
    wrap.appendChild(grid)

    const tools = document.createElement('div')
    tools.className = 'cm-lp-table-tools'
    const btn = (label: string, run: () => void) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = label
      b.addEventListener('mousedown', (e) => e.preventDefault())
      b.addEventListener('click', run)
      tools.appendChild(b)
    }
    btn(t('table.addRow'), () => {
      addRow(delimiter.map(() => ''), false)
      commit()
      ;(grid.rows[grid.rows.length - 1].cells[0] as HTMLElement).focus()
    })
    btn(t('table.addColumn'), () => {
      const at = activeCol + 1
      render(insertColumn(readTable(), activeCol))
      commit()
      activeCol = at
      ;(grid.rows[0].cells[at] as HTMLElement).focus()
    })
    btn(t('table.deleteColumn'), () => {
      const next = deleteColumn(readTable(), activeCol)
      if (!next) return
      render(next)
      commit()
      activeCol = Math.min(activeCol, next.header.length - 1)
      ;(grid.rows[0].cells[activeCol] as HTMLElement).focus()
    })
    btn(t('table.markdown'), () => {
      const from = view.posAtDOM(wrap)
      view.dispatch({ selection: { anchor: from + 1 } })
      view.focus()
    })
    wrap.appendChild(tools)
    return wrap
  }

  ignoreEvent() {
    return true
  }
}

const BLOCK_CONTAINERS = /^(Document|Blockquote|BulletList|OrderedList|ListItem)$/

function tableDecorations(state: EditorState): DecorationSet {
  const decos: Range<Decoration>[] = []
  const sel = state.selection.ranges
  syntaxTree(state).iterate({
    enter: (node) => {
      // tables sit at the top level, in quotes or in lists: skip every other subtree (paragraphs, code, …)
      if (node.name !== 'Table') return BLOCK_CONTAINERS.test(node.name)
      const from = state.doc.lineAt(node.from).from
      const to = state.doc.lineAt(node.to).to
      const text = state.sliceDoc(from, to)
      // raw Markdown only when the cursor is strictly inside the table text (the "Markdown" button
      // or a click there); focus inside a cell must not count, or editing would flip to source
      if (sel.some((r) => r.head > from && r.head < to)) return false
      if (parseTable(text)) decos.push(Decoration.replace({ widget: new TableWidget(text), block: true }).range(from, to))
      return false
    },
  })
  return Decoration.set(decos)
}

/** Block decorations must come from a state field, so tables live here rather than in the plugin. */
export const liveTables = StateField.define<DecorationSet>({
  create: tableDecorations,
  update(value, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return tableDecorations(tr.state)
    return value
  },
  provide: (f) => EditorView.decorations.from(f),
})

// ---------- properties (frontmatter) ----------

class PropertiesWidget extends WidgetType {
  constructor(readonly props: Property[], readonly key: string) {
    super()
  }

  eq(other: PropertiesWidget) {
    return other.key === this.key
  }

  toDOM(view: EditorView) {
    const wrap = document.createElement('div')
    wrap.className = 'cm-lp-props'
    wrap.title = t('props.edit')
    wrap.innerHTML = propertiesHtml(this.props)
    // a click opens the YAML for editing, on the first property line
    wrap.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return
      e.preventDefault()
      const from = view.posAtDOM(wrap)
      view.dispatch({ selection: { anchor: view.state.doc.lineAt(from).to + 1 } })
      view.focus()
    })
    return wrap
  }

  ignoreEvent() {
    return true
  }
}

function propertyDecorations(state: EditorState): DecorationSet {
  const node = syntaxTree(state).topNode.firstChild
  if (node?.name !== 'Frontmatter') return Decoration.none
  const { from, to } = node
  if (state.selection.ranges.some((r) => r.head > from && r.head <= to)) return Decoration.none
  const text = state.sliceDoc(from, to)
  const body = /^---[^\n]*\n([\s\S]*?)\n?(?:---|\.\.\.)\s*$/.exec(text)?.[1]
  const props = body === undefined ? null : parseProperties(body)
  if (!props) return Decoration.none
  return Decoration.set(Decoration.replace({ widget: new PropertiesWidget(props, body!), block: true }).range(from, to))
}

/** Frontmatter shown as properties while the cursor is outside it. */
export const liveProperties = [
  StateField.define<DecorationSet>({
    create: propertyDecorations,
    update(value, tr) {
      if (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return propertyDecorations(tr.state)
      return value
    },
    provide: (f) => EditorView.decorations.from(f),
  }),
  // with the caret at 0 the properties block sits right after it: typed text goes below the block, so it never
  // lands in front of the opening --- and turns the frontmatter into body text
  EditorState.transactionFilter.of((tr) => {
    const sel = tr.startState.selection.main
    if (!tr.docChanged || !sel.empty || sel.head !== 0 || !tr.isUserEvent('input')) return tr
    const node = syntaxTree(tr.startState).topNode.firstChild
    if (node?.name !== 'Frontmatter') return tr
    let insert = ''
    let simple = true
    tr.changes.iterChanges((fromA, toA, _fb, _tb, text) => {
      if (fromA !== 0 || toA !== 0) simple = false
      insert += text.toString()
    })
    if (!simple) return tr
    const doc = tr.startState.doc
    const end = doc.lineAt(node.to).to // end of the closing --- line
    const lead = end === doc.length ? '\n' : '' // nothing after the frontmatter yet: start a line
    const at = end === doc.length ? end : end + 1
    return { changes: { from: at, insert: lead + insert }, selection: { anchor: at + lead.length + insert.length }, userEvent: 'input', scrollIntoView: true }
  }),
]

// ---------- math blocks ----------

function mathDecorations(state: EditorState): DecorationSet {
  const sel = state.selection.ranges
  const decos = mathBlocks(state)
    .filter(([from, to]) => !sel.some((r) => r.head >= from && r.head <= to))
    .map(([from, to, tex]) => Decoration.replace({ widget: new MathWidget(tex, true), block: true }).range(from, to))
  return Decoration.set(decos)
}

/** `$$` blocks can span lines, so like tables they are block decorations from a state field. */
export const liveMath = StateField.define<DecorationSet>({
  create: mathDecorations,
  update(value, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return mathDecorations(tr.state)
    return value
  },
  provide: (f) => EditorView.decorations.from(f),
})

/** Everything Live Preview adds to the editor of the note at `path`. */
export const livePreviewExtensions = (path: string) => [livePreview(path), liveTables, liveMath, liveProperties, editorNotePath.of(path)]
