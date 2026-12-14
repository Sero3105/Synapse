// Note properties: the simple YAML subset notes use in frontmatter, read for display only.
// Anything beyond `key: value`, `key: [a, b]` and `key:` + `- item` lines returns null, and the
// caller shows the YAML as written: a property is never shown differently from what the file says.

export interface Property { key: string; values: string[]; list: boolean }

const unquote = (s: string) => s.trim().replace(/^(["'])(.*)\1$/, '$2')

/** Properties of a frontmatter body (the text between the `---` lines), or null if it is not that simple. */
export function parseProperties(yaml: string): Property[] | null {
  const out: Property[] = []
  for (const line of yaml.split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue
    const item = /^\s+-\s+(.*)$/.exec(line) ?? /^-\s+(.*)$/.exec(line)
    if (item) {
      const last = out[out.length - 1]
      if (!last || !last.list) return null
      last.values.push(unquote(item[1]))
      continue
    }
    const m = /^([A-Za-z0-9_][\w .-]*?)\s*:(?:\s+(.*))?$/.exec(line)
    if (!m) return null
    const raw = (m[2] ?? '').trim()
    if (!raw) out.push({ key: m[1], values: [], list: true })
    else if (/^\[.*\]$/.test(raw)) out.push({ key: m[1], values: raw.slice(1, -1).split(',').map(unquote).filter(Boolean), list: true })
    else if (/^[[{|>]/.test(raw)) return null
    else out.push({ key: m[1], values: [unquote(raw)], list: false })
  }
  return out.length ? out : null
}

/** Keys whose values are tags, shown with a leading #. */
export const isTagKey = (key: string) => /^tags?$/i.test(key)
