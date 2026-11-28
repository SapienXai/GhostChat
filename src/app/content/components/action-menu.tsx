import {
  createContext,
  use,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type RefObject
} from 'react'
import * as Popover from '@radix-ui/react-popover'
import { CheckIcon } from 'lucide-react'
import { cn, getRootNode } from '@/utils'

interface ActionMenuState {
  id: string
  open: boolean
  setOpen: (open: boolean) => void
  trigger: RefObject<HTMLButtonElement | null>
  content: RefObject<HTMLDivElement | null>
  focusOnOpen: RefObject<'first' | 'last' | null>
}

const ActionMenuContext = createContext<ActionMenuState>(null!)
const menuItemSelector = '[role^="menuitem"]:not(:disabled)'

function ActionMenu({ children }: Pick<ComponentProps<typeof Popover.Root>, 'children'>) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const focusOnOpen = useRef<'first' | 'last' | null>(null)

  return (
    <ActionMenuContext value={{ id, open, setOpen, trigger, content, focusOnOpen }}>
      <Popover.Root open={open} onOpenChange={setOpen}>
        {children}
      </Popover.Root>
    </ActionMenuContext>
  )
}

function focusMenuEdge(menu: HTMLDivElement | null, edge: 'first' | 'last') {
  const items = menu?.querySelectorAll<HTMLElement>(menuItemSelector)
  if (items?.length) items[edge === 'last' ? items.length - 1 : 0]?.focus()
}

function ActionMenuTrigger(props: Pick<ComponentProps<typeof Popover.Trigger>, 'asChild' | 'children'>) {
  const { id, open, setOpen, trigger, content, focusOnOpen } = use(ActionMenuContext)
  return (
    <Popover.Trigger
      {...props}
      id={id}
      ref={trigger}
      aria-haspopup="menu"
      onPointerDown={() => {
        focusOnOpen.current = null
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') focusOnOpen.current = 'first'
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return

        event.preventDefault()
        const edge = event.key === 'ArrowUp' ? 'last' : 'first'
        if (open) {
          focusMenuEdge(content.current, edge)
        } else {
          focusOnOpen.current = edge
          setOpen(true)
        }
      }}
    />
  )
}

function ActionMenuContent({ className, onCloseAutoFocus, ...props }: ComponentProps<typeof Popover.Content>) {
  const { id, setOpen, trigger, content, focusOnOpen } = use(ActionMenuContext)
  const tabbingOut = useRef(false)

  const handleMenuKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      tabbingOut.current = true
      trigger.current?.focus({ preventScroll: true })
      setOpen(false)
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return

    const items = [...event.currentTarget.querySelectorAll<HTMLElement>(menuItemSelector)]
    if (!items.length) return

    event.preventDefault()
    const current = items.indexOf(event.target as HTMLElement)
    const next = {
      ArrowDown: (current + 1) % items.length,
      ArrowUp: current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1
    }[event.key]!
    items[next]?.focus()
  }

  return (
    <Popover.Portal container={getRootNode()}>
      <Popover.Content
        {...props}
        ref={content}
        role="menu"
        aria-labelledby={id}
        sideOffset={4}
        collisionPadding={8}
        className={cn(
          'z-infinity max-h-[var(--radix-popover-content-available-height)] min-w-32 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 text-slate-800 shadow-lg outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100',
          className
        )}
        onKeyDown={handleMenuKey}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          if (focusOnOpen.current) focusMenuEdge(content.current, focusOnOpen.current)
          focusOnOpen.current = null
        }}
        onInteractOutside={(event) => {
          // Crossing the extension's shadow boundary retargets the event to its host.
          if (trigger.current && event.detail.originalEvent.composedPath().includes(trigger.current)) {
            event.preventDefault()
          }
        }}
        onCloseAutoFocus={(event) => {
          if (tabbingOut.current) {
            tabbingOut.current = false
            event.preventDefault()
            return
          }
          onCloseAutoFocus?.(event)
        }}
      />
    </Popover.Portal>
  )
}

const itemStyle =
  'flex min-h-9 w-full cursor-pointer select-none items-center gap-2 rounded-md px-2 text-left text-sm outline-none hover:bg-slate-100 focus:bg-slate-100 focus:text-slate-950 dark:hover:bg-slate-800 dark:focus:bg-slate-800 dark:focus:text-white [&_svg]:size-4'

interface ActionMenuItemProps {
  children: ComponentProps<'button'>['children']
  onSelect?: () => void
}

function ActionMenuItem({ children, onSelect }: ActionMenuItemProps) {
  const { setOpen } = use(ActionMenuContext)
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      className={itemStyle}
      onClick={() => {
        onSelect?.()
        setOpen(false)
      }}
    >
      {children}
    </button>
  )
}

function ActionMenuCheckboxItem({
  children,
  checked,
  onCheckedChange
}: Pick<ActionMenuItemProps, 'children'> & { checked: boolean; onCheckedChange?: (checked: boolean) => void }) {
  const { setOpen } = use(ActionMenuContext)
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      tabIndex={-1}
      className={itemStyle}
      onClick={() => {
        onCheckedChange?.(!checked)
        setOpen(false)
      }}
    >
      {children}
      {checked && <CheckIcon className="ml-auto" aria-hidden="true" />}
    </button>
  )
}

export { ActionMenu, ActionMenuContent, ActionMenuItem, ActionMenuCheckboxItem, ActionMenuTrigger }
