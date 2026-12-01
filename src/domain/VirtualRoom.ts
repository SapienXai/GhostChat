import { Remesh } from 'remesh'
import { EMPTY, fromEventPattern, interval, map, merge, mergeMap, of, startWith } from 'rxjs'
import { type NormalMessage, MessageType } from './MessageList'
import { VirtualRoomExtern } from '@/domain/externs/VirtualRoom'
import { IndexDBStorageExtern } from '@/domain/externs/Storage'
import UserInfoDomain from '@/domain/UserInfo'
import { getTextByteSize, upsert } from '@/utils'
import { nanoid } from 'nanoid'
import StatusModule, { Status } from '@/domain/modules/Status'
import StorageEffect from '@/domain/modules/StorageEffect'
import {
  SendType,
  type RoomMessage,
  type RoomUser,
  type FromInfo,
  type SyncUserMessage,
  type SyncStatsMessage,
  type GlobalTextMessage,
  type SyncGlobalHistoryMessage,
  type GlobalTextInput,
  type SiteStatPayload,
  type SitePeerSnapshot
} from './protocol/virtual'
import { getSiteStats, pruneSnapshots } from './protocol/siteStats'
import { sharedSiteInfo } from '@/utils/sharedSiteInfo'
import type { Delivery, DeliveryUpdate, RoomStatus } from './impls/RoomTransport'
import ChatRoomDomain from '@/domain/ChatRoom'
import { getCurrentDomainRoomId } from '@/utils/roomRouting'
import { GLOBAL_MESSAGE_LIST_STORAGE_KEY, WEB_RTC_MAX_MESSAGE_SIZE } from '@/constants/config'

const DAY_MS = 24 * 60 * 60 * 1000
const MESSAGE_ID_TTL_MS = 2 * DAY_MS
const STATS_BROADCAST_INTERVAL_MS = 30 * 1000
const GLOBAL_MESSAGE_HISTORY_LIMIT = 500

export * from './protocol/virtual'

const toGlobalTextMessage = (message: NormalMessage): GlobalTextMessage => ({
  type: SendType.GlobalText,
  id: message.id,
  peerId: message.peerId ?? '',
  sendTime: message.sendTime,
  userId: message.userId,
  username: message.username,
  userAvatar: message.userAvatar,
  body: message.body,
  atUsers: Array.isArray(message.atUsers) ? message.atUsers : [],
  reply: message.reply,
  fromInfo: message.fromInfo
    ? sharedSiteInfo(message.fromInfo.origin)
    : {
        href: '',
        hostname: '',
        origin: '',
        title: ''
      }
})

const normalizeGlobalMessage = (message: NormalMessage): NormalMessage => ({
  id: message.id,
  type: MessageType.Normal,
  roomScope: 'global',
  delivery: message.delivery,
  peerId: typeof message.peerId === 'string' ? message.peerId : undefined,
  userId: message.userId,
  username: typeof message.username === 'string' && message.username.length > 0 ? message.username : 'Unknown',
  userAvatar: typeof message.userAvatar === 'string' ? message.userAvatar : '',
  body: typeof message.body === 'string' ? message.body : '',
  sendTime: Number.isFinite(message.sendTime) ? message.sendTime : Date.now(),
  receiveTime: Number.isFinite(message.receiveTime) ? message.receiveTime : Date.now(),
  likeUsers: [],
  hateUsers: [],
  atUsers: Array.isArray(message.atUsers) ? message.atUsers : [],
  reply: message.reply,
  fromInfo:
    message.fromInfo &&
    typeof message.fromInfo.href === 'string' &&
    typeof message.fromInfo.hostname === 'string' &&
    typeof message.fromInfo.origin === 'string' &&
    typeof message.fromInfo.title === 'string'
      ? message.fromInfo
      : undefined
})

const pruneMessageTimes = (timestamps: number[], now: number) => timestamps.filter((value) => value >= now - DAY_MS)

const pruneSeenMessageIds = (messageIds: Record<string, number>, now: number) =>
  Object.fromEntries(Object.entries(messageIds).filter(([, timestamp]) => timestamp >= now - MESSAGE_ID_TTL_MS))

const VirtualRoomDomain = Remesh.domain({
  name: 'VirtualRoomDomain',
  impl: (domain) => {
    const storageEffect = new StorageEffect({
      domain,
      extern: IndexDBStorageExtern,
      key: GLOBAL_MESSAGE_LIST_STORAGE_KEY
    })
    const HistoryLoadStatus = StatusModule(domain, { name: 'Room.GlobalHistoryLoadStatusModule' })
    const userInfoDomain = domain.getDomain(UserInfoDomain())
    const chatRoomDomain = domain.getDomain(ChatRoomDomain())
    const virtualRoomExtern = domain.getExtern(VirtualRoomExtern)

    const PeerIdState = domain.state<string>({
      name: 'Room.PeerIdState',
      default: virtualRoomExtern.peerId
    })

    const PeerIdQuery = domain.query({
      name: 'Room.PeerIdQuery',
      impl: ({ get }) => {
        return get(PeerIdState())
      }
    })

    const JoinStatusModule = StatusModule(domain, {
      name: 'Room.JoinStatusModule'
    })

    const UserListState = domain.state<RoomUser[]>({
      name: 'Room.UserListState',
      default: []
    })

    const UserListQuery = domain.query({
      name: 'Room.UserListQuery',
      impl: ({ get }) => {
        return get(UserListState())
      }
    })

    const LocalMessageTimesState = domain.state<number[]>({
      name: 'Room.LocalMessageTimesState',
      default: []
    })

    const LastLocalActivityAtState = domain.state<number>({
      name: 'Room.LastLocalActivityAtState',
      default: 0
    })

    const SeenMessageIdsState = domain.state<Record<string, number>>({
      name: 'Room.SeenMessageIdsState',
      default: {}
    })

    const SiteSnapshotsState = domain.state<Record<string, Record<string, SitePeerSnapshot>>>({
      name: 'Room.SiteSnapshotsState',
      default: {}
    })

    const SiteStatsQuery = domain.query({
      name: 'Room.SiteStatsQuery',
      impl: ({ get }) => {
        return getSiteStats(get(SiteSnapshotsState()), Date.now())
      }
    })

    const GlobalTextMessageListState = domain.state<NormalMessage[]>({
      name: 'Room.GlobalTextMessageListState',
      default: []
    })

    const GlobalTextMessageListQuery = domain.query({
      name: 'Room.GlobalTextMessageListQuery',
      impl: ({ get }) => {
        return get(GlobalTextMessageListState()).toSorted((a, b) => a.sendTime - b.sendTime)
      }
    })

    const SelfUserQuery = domain.query({
      name: 'Room.SelfUserQuery',
      impl: ({ get }) => {
        const selfUser = get(UserListQuery()).find((user) => user.peerIds.includes(virtualRoomExtern.peerId))
        if (selfUser) {
          return selfUser
        }

        const userInfo = get(userInfoDomain.query.UserInfoQuery())
        return {
          userId: userInfo?.id ?? 'unknown',
          username: userInfo?.name ?? 'Unknown',
          userAvatar: userInfo?.avatar ?? '',
          joinTime: Date.now(),
          peerIds: [virtualRoomExtern.peerId],
          fromInfos: [{ ...sharedSiteInfo(document.location.origin), peerId: virtualRoomExtern.peerId }]
        }
      }
    })

    const JoinIsFinishedQuery = JoinStatusModule.query.IsFinishedQuery

    const JoinRoomCommand = domain.command({
      name: 'Room.JoinRoomCommand',
      impl: ({ get }) => {
        const userInfo = get(userInfoDomain.query.UserInfoQuery())
        const userId = userInfo?.id ?? 'unknown'
        const username = userInfo?.name ?? 'Unknown'
        const userAvatar = userInfo?.avatar ?? ''
        return [
          UpdateUserListCommand({
            type: 'create',
            user: {
              peerId: virtualRoomExtern.peerId,
              fromInfo: { ...sharedSiteInfo(document.location.origin), peerId: virtualRoomExtern.peerId },
              joinTime: Date.now(),
              userId,
              username,
              userAvatar
            }
          }),

          JoinRoomEvent(virtualRoomExtern.roomId)
        ]
      }
    })

    JoinRoomCommand.after(() => {
      virtualRoomExtern.joinRoom()
      return null
    })

    const LeaveRoomCommand = domain.command({
      name: 'Room.LeaveRoomCommand',
      impl: ({ get }) => {
        const userInfo = get(userInfoDomain.query.UserInfoQuery())
        const userId = userInfo?.id ?? 'unknown'
        const username = userInfo?.name ?? 'Unknown'
        const userAvatar = userInfo?.avatar ?? ''
        return [
          UpdateUserListCommand({
            type: 'delete',
            user: {
              peerId: virtualRoomExtern.peerId,
              fromInfo: { ...sharedSiteInfo(document.location.origin), peerId: virtualRoomExtern.peerId },
              joinTime: Date.now(),
              userId,
              username,
              userAvatar
            }
          }),
          JoinStatusModule.command.SetInitialCommand(),
          LeaveRoomEvent(virtualRoomExtern.roomId),
          SelfLeaveRoomEvent(virtualRoomExtern.roomId)
        ]
      }
    })

    LeaveRoomCommand.after(() => {
      virtualRoomExtern.leaveRoom()
      return null
    })

    const UpdateUserListCommand = domain.command({
      name: 'Room.UpdateUserListCommand',
      impl: (
        { get },
        action: {
          type: 'create' | 'delete'
          user: Omit<RoomUser, 'peerIds' | 'fromInfos'> & { peerId: string; fromInfo: FromInfo }
        }
      ) => {
        const userList = get(UserListState())
        const existUser = userList.find((user) => user.userId === action.user.userId)
        if (action.type === 'create') {
          return [
            UserListState().new(
              upsert(
                userList,
                {
                  ...action.user,
                  peerIds: [...new Set(existUser?.peerIds || []), action.user.peerId],
                  fromInfos: upsert(existUser?.fromInfos || [], action.user.fromInfo, 'peerId')
                },
                'userId'
              )
            )
          ]
        } else {
          return [
            UserListState().new(
              upsert(
                userList,
                {
                  ...action.user,
                  peerIds: existUser?.peerIds?.filter((peerId) => peerId !== action.user.peerId) || [],
                  fromInfos: existUser?.fromInfos?.filter((fromInfo) => fromInfo.peerId !== action.user.peerId) || []
                },
                'userId'
              ).filter((user) => user.peerIds.length)
            )
          ]
        }
      }
    })

    const RecordLocalTextActivityCommand = domain.command({
      name: 'Room.RecordLocalTextActivityCommand',
      impl: ({ get }, payload: { id: string; sendTime: number }) => {
        const now = Date.now()
        const normalizedTime = Math.min(payload.sendTime, now)

        const prunedSeenMessageIds = pruneSeenMessageIds(get(SeenMessageIdsState()), now)
        if (prunedSeenMessageIds[payload.id]) {
          return [SeenMessageIdsState().new(prunedSeenMessageIds)]
        }

        const nextSeenMessageIds = {
          ...prunedSeenMessageIds,
          [payload.id]: normalizedTime
        }

        const nextMessageTimes = pruneMessageTimes([...get(LocalMessageTimesState()), normalizedTime], now).slice(
          -10_000
        )

        return [
          SeenMessageIdsState().new(nextSeenMessageIds),
          LocalMessageTimesState().new(nextMessageTimes),
          LastLocalActivityAtState().new(Math.max(get(LastLocalActivityAtState()), normalizedTime))
        ]
      }
    })

    const UpsertSiteSnapshotCommand = domain.command({
      name: 'Room.UpsertSiteSnapshotCommand',
      impl: ({ get }, message: SyncStatsMessage) => {
        const now = Date.now()
        const currentSnapshots = pruneSnapshots(get(SiteSnapshotsState()), now)
        for (const [origin, peerSnapshots] of Object.entries(currentSnapshots)) {
          const previous = peerSnapshots[message.peerId]
          if (previous?.sendTime > message.sendTime) return null
          if (origin !== message.stats.origin) delete peerSnapshots[message.peerId]
        }
        const currentOriginSnapshots = currentSnapshots[message.stats.origin] ?? {}

        const nextSnapshot: SitePeerSnapshot = {
          ...message.stats,
          peerId: message.peerId,
          sendTime: message.sendTime
        }

        return [
          SiteSnapshotsState().new({
            ...currentSnapshots,
            [message.stats.origin]: {
              ...currentOriginSnapshots,
              [message.peerId]: nextSnapshot
            }
          })
        ]
      }
    })

    const SendSyncUserMessageCommand = domain.command({
      name: 'Room.SendSyncUserMessageCommand',
      impl: ({ get }, peerId?: string) => {
        const self = get(SelfUserQuery())

        const syncUserMessage: SyncUserMessage = {
          ...self,
          id: nanoid(),
          peerId: virtualRoomExtern.peerId,
          sendTime: Date.now(),
          fromInfo: {
            ...sharedSiteInfo(
              get(userInfoDomain.query.UserInfoQuery())?.shareDomainActivity ? document.location.origin : undefined
            ),
            peerId: virtualRoomExtern.peerId
          },
          type: SendType.SyncUser
        }

        virtualRoomExtern.sendMessage(syncUserMessage, peerId)
        return [SendSyncUserMessageEvent(syncUserMessage)]
      }
    })

    const SendSyncStatsMessageCommand = domain.command({
      name: 'Room.SendSyncStatsMessageCommand',
      impl: ({ get }, peerId?: string) => {
        if (get(JoinStatusModule.query.IsInitialQuery())) {
          return null
        }

        const self = get(SelfUserQuery())
        const now = Date.now()
        const siteInfo = sharedSiteInfo(document.location.origin)
        const prunedMessageTimes = pruneMessageTimes(get(LocalMessageTimesState()), now)

        const statsPayload: SiteStatPayload = {
          origin: siteInfo.origin,
          hostname: siteInfo.hostname,
          title: siteInfo.title,
          icon: siteInfo.icon,
          description: siteInfo.description,
          messages24h: prunedMessageTimes.length,
          activeUsers:
            get(chatRoomDomain.query.ActiveLocalRoomIdQuery()) === getCurrentDomainRoomId()
              ? get(chatRoomDomain.query.UserListQuery()).length
              : 0,
          lastActivityAt: get(LastLocalActivityAtState())
        }

        const syncStatsMessage: SyncStatsMessage = {
          ...self,
          id: nanoid(),
          peerId: virtualRoomExtern.peerId,
          sendTime: now,
          type: SendType.SyncStats,
          stats: statsPayload
        }

        if (get(userInfoDomain.query.UserInfoQuery())?.shareDomainActivity)
          virtualRoomExtern.sendMessage(syncStatsMessage, peerId)

        return [
          LocalMessageTimesState().new(prunedMessageTimes),
          UpsertSiteSnapshotCommand(syncStatsMessage),
          SendSyncStatsMessageEvent(syncStatsMessage)
        ]
      }
    })

    const UpsertGlobalTextMessageCommand = domain.command({
      name: 'Room.UpsertGlobalTextMessageCommand',
      impl: ({ get }, { message, delivery }: { message: GlobalTextMessage; delivery?: Delivery }) => {
        const messageList = get(GlobalTextMessageListState())
        if (messageList.some((item) => item.id === message.id)) return null
        const globalMessage: NormalMessage = normalizeGlobalMessage({
          id: message.id,
          type: MessageType.Normal,
          roomScope: 'global',
          peerId: message.peerId,
          userId: message.userId,
          username: message.username,
          userAvatar: message.userAvatar,
          body: message.body,
          sendTime: message.sendTime,
          receiveTime: Date.now(),
          likeUsers: [],
          hateUsers: [],
          atUsers: message.atUsers ?? [],
          reply: message.reply,
          fromInfo: message.fromInfo
        })
        const nextMessageList = [...messageList, { ...globalMessage, delivery }]
          .toSorted((a, b) => a.sendTime - b.sendTime)
          .slice(-GLOBAL_MESSAGE_HISTORY_LIMIT)
        return [GlobalTextMessageListState().new(nextMessageList), SyncGlobalTextMessageListToStorageEvent()]
      }
    })

    const SyncGlobalTextMessageListToStorageEvent = domain.event({
      name: 'Room.SyncGlobalTextMessageListToStorageEvent',
      impl: ({ get }) => {
        return get(GlobalTextMessageListQuery())
      }
    })

    const SyncGlobalTextMessageListToStateCommand = domain.command({
      name: 'Room.SyncGlobalTextMessageListToStateCommand',
      impl: (_, messages: NormalMessage[]) => {
        const normalizedMessages = (Array.isArray(messages) ? messages : [])
          .map((message) => normalizeGlobalMessage(message))
          .toSorted((a, b) => a.sendTime - b.sendTime)
          .slice(-GLOBAL_MESSAGE_HISTORY_LIMIT)
        return [GlobalTextMessageListState().new(normalizedMessages)]
      }
    })

    const MergeStoredGlobalMessagesCommand = domain.command({
      name: 'Room.MergeStoredGlobalMessagesCommand',
      impl: ({ get }, items: NormalMessage[]) => {
        const current = get(GlobalTextMessageListState())
        const seen = new Set(current.map((item) => item.id))
        const missing = items.filter((item) => item.type === MessageType.Normal && !seen.has(item.id))
        return missing.length ? SyncGlobalTextMessageListToStateCommand([...current, ...missing]) : null
      }
    })

    const SendGlobalTextMessageCommand = domain.command({
      name: 'Room.SendGlobalTextMessageCommand',
      impl: ({ get }, message: GlobalTextInput) => {
        const self = get(SelfUserQuery())
        const profile = get(userInfoDomain.query.UserInfoQuery())
        const fromInfo = sharedSiteInfo(
          profile?.shareDomainActivity ? (message.fromInfo?.origin ?? document.location.origin) : undefined
        )

        const globalTextMessage: GlobalTextMessage = {
          ...self,
          type: SendType.GlobalText,
          id: message.id,
          peerId: virtualRoomExtern.peerId,
          sendTime: message.sendTime,
          body: message.body,
          atUsers: message.atUsers ?? [],
          reply: message.reply,
          fromInfo
        }

        const delivery = virtualRoomExtern.sendMessage(globalTextMessage, undefined, true, message.allowRelay === true)
        return [
          SendGlobalTextMessageEvent(globalTextMessage),
          UpsertGlobalTextMessageCommand({ message: globalTextMessage, delivery })
        ]
      }
    })

    const SendSyncGlobalHistoryMessageCommand = domain.command({
      name: 'Room.SendSyncGlobalHistoryMessageCommand',
      impl: ({ get }, peerId: string) => {
        if (get(JoinStatusModule.query.IsInitialQuery())) {
          return null
        }

        const self = get(SelfUserQuery())
        const historyMessages = get(GlobalTextMessageListQuery()).map((message) => toGlobalTextMessage(message))

        const payloads = historyMessages.reduce<SyncGlobalHistoryMessage[]>((acc, current) => {
          const nextPayload: SyncGlobalHistoryMessage = {
            ...self,
            type: SendType.SyncGlobalHistory,
            id: nanoid(),
            peerId: virtualRoomExtern.peerId,
            sendTime: Date.now(),
            messages: [current]
          }

          const nextPayloadSize = getTextByteSize(JSON.stringify(nextPayload))
          if (nextPayloadSize >= WEB_RTC_MAX_MESSAGE_SIZE - 128) {
            return acc
          }

          if (!acc.length) {
            acc.push(nextPayload)
            return acc
          }

          const lastPayload = acc[acc.length - 1]
          const mergedSize = getTextByteSize(JSON.stringify(lastPayload)) + nextPayloadSize
          if (mergedSize < WEB_RTC_MAX_MESSAGE_SIZE - 128 && lastPayload.messages.length < 64) {
            lastPayload.messages.push(current)
          } else {
            acc.push(nextPayload)
          }

          return acc
        }, [])

        return payloads.map((payload) => {
          virtualRoomExtern.sendMessage(payload, peerId)
          return SendSyncGlobalHistoryMessageEvent(payload)
        })
      }
    })

    const SendSyncUserMessageEvent = domain.event<SyncUserMessage>({
      name: 'Room.SendSyncUserMessageEvent'
    })

    const SendSyncStatsMessageEvent = domain.event<SyncStatsMessage>({
      name: 'Room.SendSyncStatsMessageEvent'
    })

    const SendGlobalTextMessageEvent = domain.event<GlobalTextMessage>({
      name: 'Room.SendGlobalTextMessageEvent'
    })

    const SendSyncGlobalHistoryMessageEvent = domain.event<SyncGlobalHistoryMessage>({
      name: 'Room.SendSyncGlobalHistoryMessageEvent'
    })

    const JoinRoomEvent = domain.event<string>({
      name: 'Room.JoinRoomEvent'
    })

    const LeaveRoomEvent = domain.event<string>({
      name: 'Room.LeaveRoomEvent'
    })

    const OnMessageEvent = domain.event<RoomMessage>({
      name: 'Room.OnMessageEvent'
    })

    const OnJoinRoomEvent = domain.event<string>({
      name: 'Room.OnJoinRoomEvent'
    })

    const SelfJoinRoomEvent = domain.event<string>({
      name: 'Room.SelfJoinRoomEvent'
    })

    const OnLeaveRoomEvent = domain.event<string>({
      name: 'Room.OnLeaveRoomEvent'
    })

    const SelfLeaveRoomEvent = domain.event<string>({
      name: 'Room.SelfLeaveRoomEvent'
    })

    const OnErrorEvent = domain.event<Error>({
      name: 'Room.OnErrorEvent'
    })

    const OnGlobalTextMessageEvent = domain.event<GlobalTextMessage>({
      name: 'Room.OnGlobalTextMessageEvent'
    })

    domain.effect({
      name: 'Room.OnReadyEffect',
      impl: () =>
        fromEventPattern<string>(virtualRoomExtern.onReady, (_, unsubscribe: () => void) => unsubscribe()).pipe(
          map((roomId) => [JoinStatusModule.command.SetFinishedCommand(), SelfJoinRoomEvent(roomId)])
        )
    })
    const UpdateGlobalDeliveryCommand = domain.command({
      name: 'Room.UpdateGlobalDeliveryCommand',
      impl: ({ get }, { id, state }: DeliveryUpdate) => [
        GlobalTextMessageListState().new(
          get(GlobalTextMessageListState()).map((item) => (item.id === id ? { ...item, delivery: state } : item))
        ),
        SyncGlobalTextMessageListToStorageEvent()
      ]
    })
    domain.effect({
      name: 'Room.OnDeliveryEffect',
      impl: () =>
        fromEventPattern<DeliveryUpdate>(virtualRoomExtern.onDelivery, (_, unsubscribe: () => void) =>
          unsubscribe()
        ).pipe(map(UpdateGlobalDeliveryCommand))
    })

    domain.effect({
      name: 'Room.OnJoinRoomEffect',
      impl: () => {
        const onJoinRoom$ = fromEventPattern<string>(virtualRoomExtern.onJoinRoom, (_, unsubscribe: () => void) =>
          unsubscribe()
        ).pipe(
          mergeMap((peerId) => {
            if (virtualRoomExtern.peerId === peerId) {
              return [OnJoinRoomEvent(peerId)]
            }

            return [
              SendSyncUserMessageCommand(peerId),
              SendSyncStatsMessageCommand(peerId),
              SendSyncGlobalHistoryMessageCommand(peerId),
              OnJoinRoomEvent(peerId)
            ]
          })
        )
        return onJoinRoom$
      }
    })

    domain.effect({
      name: 'Room.OnMessageEffect',
      impl: () => {
        const onMessage$ = fromEventPattern<RoomMessage>(virtualRoomExtern.onMessage, (_, unsubscribe: () => void) =>
          unsubscribe()
        ).pipe(
          mergeMap((message) => {
            const messageEvent$ = of(OnMessageEvent(message))

            const messageCommand$ = (() => {
              switch (message.type) {
                case SendType.SyncUser:
                  return of(UpdateUserListCommand({ type: 'create', user: message }))

                case SendType.SyncStats:
                  return of(UpsertSiteSnapshotCommand(message))

                case SendType.GlobalText:
                  return of(OnGlobalTextMessageEvent(message), UpsertGlobalTextMessageCommand({ message }))
                case SendType.SyncGlobalHistory:
                  return of(...message.messages.map((item) => UpsertGlobalTextMessageCommand({ message: item })))

                default:
                  return EMPTY
              }
            })()

            return merge(messageEvent$, messageCommand$)
          })
        )
        return onMessage$
      }
    })

    domain.effect({
      name: 'Room.OnTextActivityEffect',
      impl: ({ fromEvent, get }) => {
        const onLocalText$ = fromEvent(chatRoomDomain.event.SendTextMessageEvent).pipe(
          mergeMap((message) =>
            of(
              get(chatRoomDomain.query.ActiveLocalRoomIdQuery()) === getCurrentDomainRoomId()
                ? RecordLocalTextActivityCommand({ id: message.id, sendTime: message.sendTime })
                : null,
              get(userInfoDomain.query.UserInfoQuery())?.shareDomainActivity
                ? SendGlobalTextMessageCommand(message)
                : null
            )
          )
        )

        const onRemoteText$ = fromEvent(chatRoomDomain.event.OnTextMessageEvent).pipe(
          map((message) =>
            get(chatRoomDomain.query.ActiveLocalRoomIdQuery()) === getCurrentDomainRoomId()
              ? RecordLocalTextActivityCommand({ id: message.id, sendTime: message.sendTime })
              : null
          )
        )

        return merge(onLocalText$, onRemoteText$)
      }
    })

    domain.effect({
      name: 'Room.BroadcastStatsEffect',
      impl: ({ fromEvent, get }) => {
        const trigger$ = merge(
          interval(STATS_BROADCAST_INTERVAL_MS).pipe(startWith(0)),
          fromEvent(SelfJoinRoomEvent).pipe(map(() => Date.now()))
        )

        return trigger$.pipe(
          map(() => {
            if (get(JoinStatusModule.query.IsInitialQuery())) {
              return null
            }
            return SendSyncStatsMessageCommand()
          })
        )
      }
    })

    domain.effect({
      name: 'Room.OnLeaveRoomEffect',
      impl: ({ get }) => {
        const onLeaveRoom$ = fromEventPattern<string>(virtualRoomExtern.onLeaveRoom, (_, unsubscribe: () => void) =>
          unsubscribe()
        ).pipe(
          map((peerId) => {
            if (get(JoinStatusModule.query.IsInitialQuery())) {
              return null
            }

            const existUser = get(UserListQuery()).find((user) => user.peerIds.includes(peerId))

            if (existUser) {
              return [
                UpdateUserListCommand({
                  type: 'delete',
                  user: { ...existUser, peerId, fromInfo: { ...sharedSiteInfo(document.location.origin), peerId } }
                }),
                OnLeaveRoomEvent(peerId)
              ]
            }

            return [OnLeaveRoomEvent(peerId)]
          })
        )
        return onLeaveRoom$
      }
    })

    const ConnectionState = domain.state<RoomStatus>({ name: 'Room.ConnectionState', default: 'offline' })
    const ConnectionStateQuery = domain.query({
      name: 'Room.ConnectionStateQuery',
      impl: ({ get }) => get(ConnectionState())
    })
    const SetConnectionStateCommand = domain.command({
      name: 'Room.SetConnectionStateCommand',
      impl: (_, status: RoomStatus) => [
        ConnectionState().new(status),
        status === 'joined' || status === 'peer-ready'
          ? JoinStatusModule.command.SetFinishedCommand()
          : JoinStatusModule.command.SetInitialCommand()
      ]
    })
    domain.effect({
      name: 'Room.OnStatusEffect',
      impl: () =>
        fromEventPattern<RoomStatus>(virtualRoomExtern.onStatus, (_, off: () => void) => off()).pipe(
          map(SetConnectionStateCommand)
        )
    })

    domain.effect({
      name: 'Room.OnErrorEffect',
      impl: () => {
        const onRoomError$ = fromEventPattern<Error>(virtualRoomExtern.onError, (_, unsubscribe: () => void) =>
          unsubscribe()
        ).pipe(map(OnErrorEvent))
        return onRoomError$
      }
    })

    storageEffect
      .watch<NormalMessage[]>((value) => [
        value?.length ? MergeStoredGlobalMessagesCommand(value) : null,
        HistoryLoadStatus.command.SetFinishedCommand()
      ])
      .set(SyncGlobalTextMessageListToStorageEvent)
      .get<NormalMessage[]>(
        (value) => [
          SyncGlobalTextMessageListToStateCommand(value ?? []),
          HistoryLoadStatus.command.SetFinishedCommand()
        ],
        () => HistoryLoadStatus.command.UpdateStatusCommand(Status.Failed)
      )

    return {
      query: {
        PeerIdQuery,
        ConnectionStateQuery,
        UserListQuery,
        SiteStatsQuery,
        GlobalTextMessageListQuery,
        HistoryLoadStatusQuery: HistoryLoadStatus.query.StatusQuery,
        JoinIsFinishedQuery
      },
      command: {
        JoinRoomCommand,
        LeaveRoomCommand,
        SendSyncUserMessageCommand,
        SendSyncStatsMessageCommand,
        SendGlobalTextMessageCommand,
        SendSyncGlobalHistoryMessageCommand
      },
      event: {
        SendSyncUserMessageEvent,
        SendSyncStatsMessageEvent,
        SendGlobalTextMessageEvent,
        SendSyncGlobalHistoryMessageEvent,
        JoinRoomEvent,
        SelfJoinRoomEvent,
        LeaveRoomEvent,
        SelfLeaveRoomEvent,
        OnMessageEvent,
        OnGlobalTextMessageEvent,
        OnJoinRoomEvent,
        OnLeaveRoomEvent,
        OnErrorEvent
      }
    }
  }
})

export default VirtualRoomDomain
