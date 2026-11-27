import { DanmakuExtern } from '@/domain/externs/Danmaku'

import type { TextMessage } from '@/domain/ChatRoom'
import { createElement } from 'react'
import DanmakuMessage from '@/app/content/components/danmaku-message'
import { createRoot, type Root } from 'react-dom/client'
import type { Manager } from 'danmu'
import { create } from 'danmu'
import { LocalStorageImpl } from './Storage'
import { defaultStatusState, type AppStatus } from '../AppStatus'
import { APP_STATUS_STORAGE_KEY } from '@/constants/config'

export class Danmaku {
  private container?: Element
  private readonly manager: Manager<TextMessage>
  private readonly roots = new Map<HTMLElement, Root>()

  constructor() {
    this.manager = create<TextMessage>({
      durationRange: [7000, 10000],
      plugin: {
        $createNode: (manager, node) => {
          if (!this.container) return
          const root = createRoot(node)
          this.roots.set(node, root)
          root.render(
            createElement(DanmakuMessage, {
              data: manager.data,
              onClick: async () => {
                const appStatus = await LocalStorageImpl.value.get<AppStatus>(APP_STATUS_STORAGE_KEY)
                await LocalStorageImpl.value.set<AppStatus>(APP_STATUS_STORAGE_KEY, {
                  ...(appStatus ?? defaultStatusState),
                  open: true,
                  unread: 0
                })
              },
              onMouseEnter: () => manager.pause(),
              onMouseLeave: () => manager.resume()
            })
          )
        },
        $destroyed: (message) => {
          if (message.node) this.releaseRoot(message.node)
        }
      }
    })
  }

  mount(container: HTMLElement) {
    if (this.container === container) return
    if (this.container) this.unmount()
    this.container = container
    this.manager.mount(container)
    this.manager.startPlaying()
  }

  unmount() {
    if (!this.container) return
    this.container = undefined
    this.manager.stopPlaying()
    this.clear()
    this.manager.unmount()
  }

  push(message: TextMessage) {
    if (this.container) this.manager.push(message)
  }

  unshift(message: TextMessage) {
    if (this.container) this.manager.unshift(message)
  }

  clear() {
    this.manager.clear()
    for (const node of this.roots.keys()) this.releaseRoot(node)
  }

  private releaseRoot(node: HTMLElement) {
    const root = this.roots.get(node)
    if (!root) return
    this.roots.delete(node)
    // A settings change can invoke this from the parent React effect cleanup.
    queueMicrotask(() => root.unmount())
  }
}

export const DanmakuImpl = DanmakuExtern.impl(new Danmaku())
