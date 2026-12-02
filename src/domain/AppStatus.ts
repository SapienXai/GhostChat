import { Remesh } from 'remesh'
import StatusModule from './modules/Status'
import { LocalStorageExtern } from './externs/Storage'
import { APP_STATUS_STORAGE_KEY } from '@/constants/config'
import StorageEffect from './modules/StorageEffect'
import ChatRoomDomain, { SendType } from '@/domain/ChatRoom'
import { map } from 'rxjs'
import { DEFAULT_PANEL_HEIGHT } from '@/utils/widgetGeometry'
import { canonicalStoredRoomId, getCurrentDomainRoomId } from '@/utils/roomRouting'

export interface AppStatus {
  open: boolean
  unread: number
  unreadRoomId?: string
  panelWidth?: number
  panelHeight?: number
  position: { x: number; y: number }
}

export const defaultStatusState = {
  open: false,
  unread: 0,
  panelWidth: 400,
  panelHeight: DEFAULT_PANEL_HEIGHT,
  position: { x: window.innerWidth - 42, y: window.innerHeight - 16 }
}

const AppStatusDomain = Remesh.domain({
  name: 'AppStatusDomain',
  impl: (domain) => {
    const storageEffect = new StorageEffect({
      domain,
      extern: LocalStorageExtern,
      key: APP_STATUS_STORAGE_KEY
    })
    const chatRoomDomain = domain.getDomain(ChatRoomDomain())

    const StatusLoadModule = StatusModule(domain, {
      name: 'AppStatus.LoadStatusModule'
    })

    const StatusLoadIsFinishedQuery = domain.query({
      name: 'AppStatus.StatusLoadIsFinishedQuery',
      impl: ({ get }) => {
        return get(StatusLoadModule.query.IsFinishedQuery())
      }
    })

    const StatusState = domain.state<AppStatus>({
      name: 'AppStatus.StatusState',
      default: defaultStatusState
    })

    const OpenQuery = domain.query({
      name: 'AppStatus.IsOpenQuery',
      impl: ({ get }) => {
        return get(StatusState()).open
      }
    })

    function roomUnread(status: AppStatus, roomId: string) {
      const savedRoomId = canonicalStoredRoomId(status.unreadRoomId) ?? getCurrentDomainRoomId()
      return savedRoomId === roomId ? status.unread : 0
    }

    const UnreadQuery = domain.query({
      name: 'AppStatus.UnreadQuery',
      impl: ({ get }) => {
        return roomUnread(get(StatusState()), get(chatRoomDomain.query.ActiveLocalRoomIdQuery()))
      }
    })

    const PositionQuery = domain.query({
      name: 'AppStatus.PositionQuery',
      impl: ({ get }) => {
        return get(StatusState()).position
      }
    })

    const HasUnreadQuery = domain.query({
      name: 'AppStatus.HasUnreadQuery',
      impl: ({ get }) => {
        return get(UnreadQuery()) > 0
      }
    })

    const UpdateOpenCommand = domain.command({
      name: 'AppStatus.UpdateOpenCommand',
      impl: ({ get }, value: boolean) => {
        const status = get(StatusState())
        return UpdateStatusCommand({
          ...status,
          unread: value ? 0 : status.unread,
          open: value
        })
      }
    })

    const UpdateUnreadCommand = domain.command({
      name: 'AppStatus.UpdateUnreadCommand',
      impl: ({ get }, value: number) => {
        const status = get(StatusState())
        return UpdateStatusCommand({
          ...status,
          unread: value,
          unreadRoomId: get(chatRoomDomain.query.ActiveLocalRoomIdQuery())
        })
      }
    })

    const UpdatePositionCommand = domain.command({
      name: 'AppStatus.UpdatePositionCommand',
      impl: ({ get }, value: { x: number; y: number }) => {
        const status = get(StatusState())
        return UpdateStatusCommand({
          ...status,
          position: value
        })
      }
    })

    const PanelWidthQuery = domain.query({
      name: 'AppStatus.PanelWidthQuery',
      impl: ({ get }) => {
        const width = get(StatusState()).panelWidth
        return typeof width === 'number' && Number.isFinite(width) ? width : 400
      }
    })

    const UpdatePanelWidthCommand = domain.command({
      name: 'AppStatus.UpdatePanelWidthCommand',
      impl: ({ get }, panelWidth: number) => UpdateStatusCommand({ ...get(StatusState()), panelWidth })
    })

    const PanelHeightQuery = domain.query({
      name: 'AppStatus.PanelHeightQuery',
      impl: ({ get }) => {
        const height = get(StatusState()).panelHeight
        return typeof height === 'number' && Number.isFinite(height) ? height : DEFAULT_PANEL_HEIGHT
      }
    })

    const UpdatePanelHeightCommand = domain.command({
      name: 'AppStatus.UpdatePanelHeightCommand',
      impl: ({ get }, panelHeight: number) => UpdateStatusCommand({ ...get(StatusState()), panelHeight })
    })

    const PreviewPositionCommand = domain.command({
      name: 'AppStatus.PreviewPositionCommand',
      impl: ({ get }, position: AppStatus['position']) => StatusState().new({ ...get(StatusState()), position })
    })

    const UpdateStatusCommand = domain.command({
      name: 'AppStatus.UpdateStatusCommand',
      impl: (_, value: AppStatus) => {
        return [StatusState().new(value), SyncToStorageEvent()]
      }
    })

    const LoadStatusCommand = domain.command({
      name: 'AppStatus.LoadStatusCommand',
      impl: (_, value: AppStatus) => StatusState().new(value)
    })

    const SyncToStorageEvent = domain.event({
      name: 'UserInfo.SyncToStorageEvent',
      impl: ({ get }) => {
        return get(StatusState())
      }
    })

    storageEffect
      .set(SyncToStorageEvent)
      .get<AppStatus>((value) => [
        LoadStatusCommand(value ?? defaultStatusState),
        StatusLoadModule.command.SetFinishedCommand()
      ])
      .watch<AppStatus>((value) => (value ? LoadStatusCommand(value) : null))

    domain.effect({
      name: 'OnMessageEffect',
      impl: ({ fromEvent, get }) => {
        const onMessage$ = fromEvent(chatRoomDomain.event.OnMessageEvent).pipe(
          map((message) => {
            const status = get(StatusState())
            if (!status.open && message.type === SendType.Text) {
              return UpdateUnreadCommand(get(UnreadQuery()) + 1)
            }
            return null
          })
        )
        return onMessage$
      }
    })

    return {
      query: {
        OpenQuery,
        UnreadQuery,
        HasUnreadQuery,
        PositionQuery,
        PanelWidthQuery,
        PanelHeightQuery,
        StatusLoadIsFinishedQuery
      },
      command: {
        UpdateOpenCommand,
        UpdateUnreadCommand,
        UpdatePositionCommand,
        UpdatePanelWidthCommand,
        UpdatePanelHeightCommand,
        PreviewPositionCommand
      },
      event: {
        SyncToStorageEvent
      }
    }
  }
})

export default AppStatusDomain
