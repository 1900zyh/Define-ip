import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useRef } from 'react'
import { Ellipsis, type LucideIcon } from 'lucide-react'

interface RowAction {
  label: string
  icon: LucideIcon
  disabled?: boolean
  onSelect: (trigger: HTMLButtonElement) => void
  focusAfterSelect?: () => HTMLElement | null
}

export function RowActions({ name, actions }: { name: string; actions: RowAction[] }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const focusAfterSelect = useRef<(() => HTMLElement | null) | undefined>()
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger asChild>
      <button ref={trigger} type="button" className="btn row-actions-trigger" aria-label={`更多操作 · ${name}`} title="更多操作"><Ellipsis size={19} aria-hidden="true" /></button>
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="row-actions-menu" align="end" sideOffset={6} collisionPadding={12} aria-label={`${name}操作`} onCloseAutoFocus={event => {
        const target = focusAfterSelect.current?.()
        focusAfterSelect.current = undefined
        if (target) { event.preventDefault(); target.focus() }
      }}>
        {actions.map(action => <DropdownMenu.Item key={action.label} className="row-actions-item" disabled={action.disabled} onSelect={() => {
          if (!trigger.current) return
          focusAfterSelect.current = action.focusAfterSelect
          action.onSelect(trigger.current)
        }} aria-label={`${action.label} · ${name}`}>
          <action.icon size={17} aria-hidden="true" />{action.label}
        </DropdownMenu.Item>)}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
}
