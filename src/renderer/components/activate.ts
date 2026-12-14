// Clickable rows that are not buttons (they hold text selections, checkboxes or nested buttons):
// one place gives them a role, keyboard focus, and Enter/Space doing what a click does.
import type React from 'react'

type OpenEvent = React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>

/** `holdsButton`: the row contains its own button, so it takes no button role (no nested controls). */
export function activate(open: (e: OpenEvent) => void, { holdsButton = false } = {}) {
  return {
    role: holdsButton ? undefined : ('button' as const),
    tabIndex: 0,
    onClick: open,
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      // keys typed in a control inside the row (a checkbox, a button) belong to that control
      if ((e.key !== 'Enter' && e.key !== ' ') || e.target !== e.currentTarget) return
      e.preventDefault()
      open(e)
    },
  }
}
