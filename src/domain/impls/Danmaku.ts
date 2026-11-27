import { DanmakuExtern } from '@/domain/externs/Danmaku'

import type { TextMessage } from '@/domain/ChatRoom'
import { createElement } from 'react'
import DanmakuMessage from '@/app/content/components/danmaku-message'
import { createRoot } from 'react-dom/client'
import type { Manager } from 'danmu'
import { create } from 'danmu'
import { LocalStorageImpl } from './Storage'
import { defaultStatusState, type AppStatus } from '../AppStatus'
import { APP_STATUS_STORAGE_KEY } from '@/constants/config'

export class Danmaku {
  private container?: Element
  private manager?: Manager<TextMessage>
  constructor() {
    this.manager = create<TextMessage>({
      durationRange: [7000, 10000],
      plugin: {
        $createNode(manager) {
          if (!manager.node) return
          createRoot(manager.node).render(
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
        }
      }
    })
  }

  mount(container: HTMLElement) {
    this.container = container
    this.manager!.mount(container)
    this.manager!.startPlaying()
  }

  unmount() {
    if (!this.container) {
      throw new Error('Danmaku not mounted')
    }
    this.manager!.unmount()
  }

  push(message: TextMessage) {
    if (!this.container) {
      throw new Error('Danmaku not mounted')
    }
    this.manager!.push(message)
  }

  unshift(message: TextMessage) {
    if (!this.container) {
      throw new Error('Danmaku not mounted')
    }
    this.manager!.unshift(message)
  }

  clear() {
    if (!this.container) {
      throw new Error('Danmaku not mounted')
    }
    this.manager!.clear()
  }
}

export const DanmakuImpl = DanmakuExtern.impl(new Danmaku())
