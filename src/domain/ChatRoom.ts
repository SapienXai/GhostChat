import { Remesh } from 'remesh'
import { map, merge, of, EMPTY, mergeMap, fromEventPattern, interval, startWith } from 'rxjs'
import type { AtUser, MessageFromInfo, MessageReply, NormalMessage } from './MessageList'
import { ChatRoomExtern } from '@/domain/externs/ChatRoom'
import type { RoomScope } from '@/domain/externs/ChatRoom'
import MessageListDomain, { MessageType } from '@/domain/MessageList'
import UserInfoDomain from '@/domain/UserInfo'
import { desert, upsert } from '@/utils'
import { nanoid } from 'nanoid'
import StatusModule from '@/domain/modules/Status'
import {
  SendType,
  type RoomMessage,
  type TextMessage,
  type LikeMessage,
  type HateMessage,
  type TypingMessage,
  type AwayMessage,
  type SyncUserMessage,
  type RoomUser
} from './protocol/chat'
import { sharedRoomInfo } from '@/utils/sharedSiteInfo'
import type { DeliveryUpdate, RoomStatus } from './impls/RoomTransport'
import { getCurrentDomainRoomId, parseRoomId, toTransportRoomId } from '@/utils/roomRouting'

export { MessageType }

export * from './protocol/chat'
const SYNC_USER_BROADCAST_INTERVAL_MS = 20_000

const PROMPT_DEDUP_WINDOW_MS = 45_000
const PRESENCE_PROMPT_COOLDOWN_MS = 30_000

const ChatRoomDomain = Remesh.domain({
  name: 'ChatRoomDomain',
  impl: (domain) => {
    const messageListDomain = domain.getDomain(MessageListDomain())
    const userInfoDomain = domain.getDomain(UserInfoDomain())
    const chatRoomExtern = domain.getExtern(ChatRoomExtern)

    const PeerIdState = domain.state<string>({
      name: 'Room.PeerIdState',
      default: chatRoomExtern.peerId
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

    const RoomScopeState = domain.state<RoomScope>({
      name: 'Room.RoomScopeState',
      default: chatRoomExtern.scope
    })

    const RoomScopeQuery = domain.query({
      name: 'Room.RoomScopeQuery',
      impl: ({ get }) => {
        return get(RoomScopeState())
      }
    })

    const ActiveLocalRoomIdState = domain.state<string>({
      name: 'Room.ActiveLocalRoomIdState',
      default: getCurrentDomainRoomId()
    })

    const ActiveLocalRoomIdQuery = domain.query({
      name: 'Room.ActiveLocalRoomIdQuery',
      impl: ({ get }) => {
        return get(ActiveLocalRoomIdState())
      }
    })

    const ReplyTargetState = domain.state<MessageReply | null>({
      name: 'Room.ReplyTargetState',
      default: null
    })

    const ReplyTargetQuery = domain.query({
      name: 'Room.ReplyTargetQuery',
      impl: ({ get }) => {
        return get(ReplyTargetState())
      }
    })

    const ConnectionStateState = domain.state<RoomStatus>({
      name: 'Room.ConnectionStateState',
      default: 'offline'
    })

    const ConnectionStateQuery = domain.query({
      name: 'Room.ConnectionStateQuery',
      impl: ({ get }) => {
        return get(ConnectionStateState())
      }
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

    const TypingUsersState = domain.state<Set<string>>({
      name: 'Room.TypingUsersState',
      default: new Set()
    })

    const TypingUsersQuery = domain.query({
      name: 'Room.TypingUsersQuery',
      impl: ({ get }) => {
        const typingUserIds = get(TypingUsersState())
        const userList = get(UserListQuery())
        return userList.filter((user) => typingUserIds.has(user.userId))
      }
    })

    const AwayUsersState = domain.state<Set<string>>({
      name: 'Room.AwayUsersState',
      default: new Set()
    })

    const AwayUsersQuery = domain.query({
      name: 'Room.AwayUsersQuery',
      impl: ({ get }) => {
        const awayUserIds = get(AwayUsersState())
        const userList = get(UserListQuery())
        return userList.filter((user) => awayUserIds.has(user.userId))
      }
    })

    const PresencePromptCooldownState = domain.state<Record<string, number>>({
      name: 'Room.PresencePromptCooldownState',
      default: {}
    })

    const SelfUserQuery = domain.query({
      name: 'Room.SelfUserQuery',
      impl: ({ get }) => {
        const selfUser = get(UserListQuery()).find((user) => user.peerIds.includes(chatRoomExtern.peerId))
        if (selfUser) {
          return selfUser
        }
        const userInfo = get(userInfoDomain.query.UserInfoQuery())
        return {
          userId: userInfo?.id ?? 'unknown',
          username: userInfo?.name ?? 'Unknown',
          userAvatar: userInfo?.avatar ?? '',
          joinTime: Date.now(),
          peerIds: [chatRoomExtern.peerId]
        }
      }
    })

    const LastMessageTimeQuery = domain.query({
      name: 'Room.LastMessageTimeQuery',
      impl: ({ get }) => {
        const activeLocalRoomId = get(ActiveLocalRoomIdQuery())
        return (
          get(messageListDomain.query.ListQuery())
            .filter(
              (message) =>
                message.type === MessageType.Normal &&
                (typeof message.localRoomId === 'string'
                  ? message.localRoomId === activeLocalRoomId
                  : activeLocalRoomId === getCurrentDomainRoomId())
            )
            .toSorted((a, b) => b.sendTime - a.sendTime)[0]?.sendTime ?? new Date(1970, 1, 1).getTime()
        )
      }
    })

    const canCreatePromptMessage = (get: any, userId: string, body: string, localRoomId: string) => {
      const now = Date.now()
      const recentDuplicate = get(messageListDomain.query.ListQuery()).some((message: any) => {
        return (
          message.type === MessageType.Prompt &&
          message.userId === userId &&
          message.body === body &&
          (typeof message.localRoomId === 'string'
            ? message.localRoomId === localRoomId
            : localRoomId === getCurrentDomainRoomId()) &&
          now - message.sendTime < PROMPT_DEDUP_WINDOW_MS
        )
      })

      return !recentDuplicate
    }

    const canPassPresencePromptCooldown = (get: any, userId: string, localRoomId: string) => {
      const now = Date.now()
      const key = `${localRoomId}:${userId}`
      const cooldownMap = get(PresencePromptCooldownState()) as Record<string, number>
      const lastPromptAt = cooldownMap[key] ?? 0
      return now - lastPromptAt >= PRESENCE_PROMPT_COOLDOWN_MS
    }

    const JoinIsFinishedQuery = JoinStatusModule.query.IsFinishedQuery

    const SetConnectionStateCommand = domain.command({
      name: 'Room.SetConnectionStateCommand',
      impl: (_, state: RoomStatus) => {
        return [ConnectionStateState().new(state)]
      }
    })

    const MarkPresencePromptCommand = domain.command({
      name: 'Room.MarkPresencePromptCommand',
      impl: ({ get }, payload: { userId: string; localRoomId: string }) => {
        const key = `${payload.localRoomId}:${payload.userId}`
        return [PresencePromptCooldownState().new({ ...get(PresencePromptCooldownState()), [key]: Date.now() })]
      }
    })

    const JoinRoomCommand = domain.command({
      name: 'Room.JoinRoomCommand',
      impl: ({ get }) => {
        const userInfo = get(userInfoDomain.query.UserInfoQuery())
        const userId = userInfo?.id ?? 'unknown'
        const username = userInfo?.name ?? 'Unknown'
        const userAvatar = userInfo?.avatar ?? ''
        const promptBody = `"${username}" joined the chat`
        const localRoomId = get(ActiveLocalRoomIdQuery())
        const shouldCreateJoinPrompt =
          canCreatePromptMessage(get, userId, promptBody, localRoomId) &&
          canPassPresencePromptCooldown(get, userId, localRoomId)
        return [
          RoomScopeState().new('local'),
          ReplyTargetState().new(null),
          UpdateUserListCommand({
            type: 'create',
            user: { peerId: chatRoomExtern.peerId, joinTime: Date.now(), userId, username, userAvatar }
          }),
          shouldCreateJoinPrompt
            ? messageListDomain.command.CreateItemCommand({
                id: nanoid(),
                userId,
                username,
                userAvatar,
                body: promptBody,
                type: MessageType.Prompt,
                sendTime: Date.now(),
                receiveTime: Date.now(),
                localRoomId
              })
            : null,
          shouldCreateJoinPrompt ? MarkPresencePromptCommand({ userId, localRoomId }) : null,
          JoinRoomEvent(chatRoomExtern.roomId),
          null
        ]
      }
    })

    JoinRoomCommand.after(() => {
      chatRoomExtern.joinRoom()
      return null
    })

    const LeaveRoomCommand = domain.command({
      name: 'Room.LeaveRoomCommand',
      impl: ({ get }) => {
        const userInfo = get(userInfoDomain.query.UserInfoQuery())
        const userId = userInfo?.id ?? 'unknown'
        const username = userInfo?.name ?? 'Unknown'
        const userAvatar = userInfo?.avatar ?? ''
        const promptBody = `"${username}" left the chat`
        const localRoomId = get(ActiveLocalRoomIdQuery())
        const shouldCreateLeavePrompt =
          canCreatePromptMessage(get, userId, promptBody, localRoomId) &&
          canPassPresencePromptCooldown(get, userId, localRoomId)
        return [
          RoomScopeState().new('local'),
          ReplyTargetState().new(null),
          shouldCreateLeavePrompt
            ? messageListDomain.command.CreateItemCommand({
                id: nanoid(),
                userId,
                username,
                userAvatar,
                body: promptBody,
                type: MessageType.Prompt,
                sendTime: Date.now(),
                receiveTime: Date.now(),
                localRoomId
              })
            : null,
          shouldCreateLeavePrompt ? MarkPresencePromptCommand({ userId, localRoomId }) : null,
          UpdateUserListCommand({
            type: 'delete',
            user: { peerId: chatRoomExtern.peerId, joinTime: Date.now(), userId, username, userAvatar }
          }),
          JoinStatusModule.command.SetInitialCommand(),
          LeaveRoomEvent(chatRoomExtern.roomId),
          SelfLeaveRoomEvent(chatRoomExtern.roomId)
        ]
      }
    })

    LeaveRoomCommand.after(() => {
      chatRoomExtern.leaveRoom()
      return null
    })

    const ApplyRoomScopeCommand = domain.command({
      name: 'Room.ApplyRoomScopeCommand',
      impl: (_, scope: RoomScope) => {
        return [RoomScopeState().new(scope)]
      }
    })

    ApplyRoomScopeCommand.after(() => null)

    const SwitchRoomScopeCommand = domain.command({
      name: 'Room.SwitchRoomScopeCommand',
      impl: ({ get }, scope: RoomScope) => {
        if (get(RoomScopeQuery()) === scope) {
          return null
        }
        return [ApplyRoomScopeCommand(scope), ReplyTargetState().new(null)]
      }
    })

    const RouteToRoomCommand = domain.command({
      name: 'Room.RouteToRoomCommand',
      impl: ({ get }, roomId: string) => {
        const parsedRoomId = parseRoomId(roomId)
        if (!parsedRoomId) {
          return null
        }

        if (parsedRoomId.type === 'global') {
          if (get(RoomScopeQuery()) === 'global') {
            return null
          }
          return [ApplyRoomScopeCommand('global'), ReplyTargetState().new(null)]
        }

        const currentLocalRoomId = get(ActiveLocalRoomIdQuery())
        const shouldReconnect = currentLocalRoomId !== parsedRoomId.roomId

        return [
          ActiveLocalRoomIdState().new(parsedRoomId.roomId),
          ApplyRoomScopeCommand('local'),
          ReplyTargetState().new(null),
          shouldReconnect ? JoinStatusModule.command.SetInitialCommand() : null,
          shouldReconnect
            ? UserListState().new(get(UserListQuery()).filter((user) => user.peerIds.includes(chatRoomExtern.peerId)))
            : null,
          shouldReconnect ? TypingUsersState().new(new Set()) : null,
          shouldReconnect ? AwayUsersState().new(new Set()) : null
        ]
      }
    })

    RouteToRoomCommand.after((_, roomId) => {
      const parsedRoomId = parseRoomId(roomId)
      if (parsedRoomId?.type === 'domain') {
        chatRoomExtern.setLocalRoomId(toTransportRoomId(parsedRoomId.roomId))
      }
      return null
    })

    const SetReplyTargetCommand = domain.command({
      name: 'Room.SetReplyTargetCommand',
      impl: (_, reply: MessageReply) => {
        return [ReplyTargetState().new(reply)]
      }
    })

    const ClearReplyTargetCommand = domain.command({
      name: 'Room.ClearReplyTargetCommand',
      impl: () => {
        return [ReplyTargetState().new(null)]
      }
    })

    const SendTextMessageCommand = domain.command({
      name: 'Room.SendTextMessageCommand',
      impl: (
        { get },
        message: string | { body: string; atUsers: AtUser[]; reply?: MessageReply; allowRelay?: boolean }
      ) => {
        const self = get(SelfUserQuery())
        const localRoomId = get(ActiveLocalRoomIdQuery())
        const fromInfo: MessageFromInfo = sharedRoomInfo(localRoomId)

        const textMessage: TextMessage = {
          ...self,
          id: nanoid(),
          peerId: chatRoomExtern.peerId,
          type: SendType.Text,
          sendTime: Date.now(),
          body: typeof message === 'string' ? message : message.body,
          atUsers: typeof message === 'string' ? [] : message.atUsers,
          reply: typeof message === 'string' ? undefined : message.reply,
          fromInfo
        }

        const delivery = chatRoomExtern.sendMessage(
          textMessage,
          undefined,
          true,
          typeof message !== 'string' && message.allowRelay === true
        )
        const listMessage: NormalMessage = {
          ...textMessage,
          delivery,
          type: MessageType.Normal,
          roomScope: 'local',
          localRoomId,
          receiveTime: Date.now(),
          likeUsers: [],
          hateUsers: [],
          atUsers: typeof message === 'string' ? [] : message.atUsers,
          reply: typeof message === 'string' ? undefined : message.reply,
          fromInfo
        }

        return [
          messageListDomain.command.CreateItemCommand(listMessage),
          SendTextMessageEvent(textMessage),
          ReplyTargetState().new(null)
        ]
      }
    })

    const SendLikeMessageCommand = domain.command({
      name: 'Room.SendLikeMessageCommand',
      impl: ({ get }, messageId: string) => {
        const self = get(SelfUserQuery())
        const localMessage = get(messageListDomain.query.ItemQuery(messageId)) as NormalMessage

        const likeMessage: LikeMessage = {
          ...self,
          id: messageId,
          sendTime: Date.now(),
          operationId: nanoid(),
          type: SendType.Like
        }
        const listMessage: NormalMessage = {
          ...localMessage,
          likeUsers: desert(localMessage.likeUsers, likeMessage, 'userId')
        }
        chatRoomExtern.sendMessage(likeMessage)
        return [messageListDomain.command.UpdateItemCommand(listMessage), SendLikeMessageEvent(likeMessage)]
      }
    })

    const SendHateMessageCommand = domain.command({
      name: 'Room.SendHateMessageCommand',
      impl: ({ get }, messageId: string) => {
        const self = get(SelfUserQuery())
        const localMessage = get(messageListDomain.query.ItemQuery(messageId)) as NormalMessage

        const hateMessage: HateMessage = {
          ...self,
          id: messageId,
          sendTime: Date.now(),
          operationId: nanoid(),
          type: SendType.Hate
        }
        const listMessage: NormalMessage = {
          ...localMessage,
          hateUsers: desert(localMessage.hateUsers, hateMessage, 'userId')
        }
        chatRoomExtern.sendMessage(hateMessage)
        return [messageListDomain.command.UpdateItemCommand(listMessage), SendHateMessageEvent(hateMessage)]
      }
    })

    const SendTypingMessageCommand = domain.command({
      name: 'Room.SendTypingMessageCommand',
      impl: ({ get }, isTyping: boolean) => {
        const self = get(SelfUserQuery())

        const typingMessage: TypingMessage = {
          ...self,
          id: nanoid(),
          sendTime: Date.now(),
          type: SendType.Typing,
          isTyping
        }

        chatRoomExtern.sendMessage(typingMessage)
        return [SendTypingMessageEvent(typingMessage)]
      }
    })

    const SendAwayMessageCommand = domain.command({
      name: 'Room.SendAwayMessageCommand',
      impl: ({ get }, isAway: boolean) => {
        const self = get(SelfUserQuery())

        const awayMessage: AwayMessage = {
          ...self,
          id: nanoid(),
          sendTime: Date.now(),
          type: SendType.Away,
          isAway
        }

        chatRoomExtern.sendMessage(awayMessage)
        return [SendAwayMessageEvent(awayMessage)]
      }
    })

    const SendSyncUserMessageCommand = domain.command({
      name: 'Room.SendSyncUserMessageCommand',
      impl: ({ get }, peerId?: string) => {
        const self = get(SelfUserQuery())
        const lastMessageTime = get(LastMessageTimeQuery())

        const syncUserMessage: SyncUserMessage = {
          ...self,
          id: nanoid(),
          peerId: chatRoomExtern.peerId,
          sendTime: Date.now(),
          lastMessageTime,
          type: SendType.SyncUser
        }

        chatRoomExtern.sendMessage(syncUserMessage, peerId)
        return [SendSyncUserMessageEvent(syncUserMessage)]
      }
    })

    const UpdateUserListCommand = domain.command({
      name: 'Room.UpdateUserListCommand',
      impl: ({ get }, action: { type: 'create' | 'delete'; user: Omit<RoomUser, 'peerIds'> & { peerId: string } }) => {
        const userList = get(UserListState())
        const existUser = userList.find((user) => user.userId === action.user.userId)
        if (action.type === 'create') {
          return [
            UserListState().new(
              upsert(
                userList,
                { ...action.user, peerIds: [...new Set(existUser?.peerIds || []), action.user.peerId] },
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
                  peerIds: existUser?.peerIds?.filter((peerId) => peerId !== action.user.peerId) || []
                },
                'userId'
              ).filter((user) => user.peerIds.length)
            )
          ]
        }
      }
    })

    const UpdateTypingUsersCommand = domain.command({
      name: 'Room.UpdateTypingUsersCommand',
      impl: (_, typingUsers: Set<string>) => {
        return [TypingUsersState().new(typingUsers)]
      }
    })

    const UpdateAwayUsersCommand = domain.command({
      name: 'Room.UpdateAwayUsersCommand',
      impl: (_, awayUsers: Set<string>) => {
        return [AwayUsersState().new(awayUsers)]
      }
    })

    const SendSyncUserMessageEvent = domain.event<SyncUserMessage>({
      name: 'Room.SendSyncUserMessageEvent'
    })

    const SendTextMessageEvent = domain.event<TextMessage>({
      name: 'Room.SendTextMessageEvent'
    })

    const SendLikeMessageEvent = domain.event<LikeMessage>({
      name: 'Room.SendLikeMessageEvent'
    })

    const SendHateMessageEvent = domain.event<HateMessage>({
      name: 'Room.SendHateMessageEvent'
    })

    const SendTypingMessageEvent = domain.event<TypingMessage>({
      name: 'Room.SendTypingMessageEvent'
    })

    const SendAwayMessageEvent = domain.event<AwayMessage>({
      name: 'Room.SendAwayMessageEvent'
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

    const OnTextMessageEvent = domain.event<TextMessage>({
      name: 'Room.OnTextMessageEvent'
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

    domain.effect({
      name: 'Room.OnDeliveryEffect',
      impl: ({ get }) =>
        fromEventPattern<DeliveryUpdate>(chatRoomExtern.onDelivery, (_, unsubscribe: () => void) => unsubscribe()).pipe(
          map(({ id, state }) => {
            if (!get(messageListDomain.query.HasItemQuery(id))) return null
            const message = get(messageListDomain.query.ItemQuery(id))
            return message.type === MessageType.Normal && message.delivery
              ? messageListDomain.command.UpdateItemCommand({ ...message, delivery: state })
              : null
          })
        )
    })

    domain.effect({
      name: 'Room.OnReadyEffect',
      impl: () => {
        const onReady$ = fromEventPattern<string>(chatRoomExtern.onReady, (_, unsubscribe: () => void) =>
          unsubscribe()
        ).pipe(
          map((roomId) => {
            return [JoinStatusModule.command.SetFinishedCommand(), SelfJoinRoomEvent(roomId)]
          })
        )
        return onReady$
      }
    })

    domain.effect({
      name: 'Room.OnJoinRoomEffect',
      impl: () => {
        const onJoinRoom$ = fromEventPattern<string>(chatRoomExtern.onJoinRoom, (_, unsubscribe: () => void) =>
          unsubscribe()
        ).pipe(
          mergeMap((peerId) => {
            // console.log('onJoinRoom', peerId)
            if (chatRoomExtern.peerId === peerId) {
              return [OnJoinRoomEvent(peerId)]
            } else {
              return [SendSyncUserMessageCommand(peerId), OnJoinRoomEvent(peerId)]
            }
          })
        )
        return onJoinRoom$
      }
    })

    domain.effect({
      name: 'Room.BroadcastSyncUserEffect',
      impl: ({ get, fromEvent }) => {
        const trigger$ = merge(
          interval(SYNC_USER_BROADCAST_INTERVAL_MS).pipe(startWith(0)),
          fromEvent(SelfJoinRoomEvent).pipe(map(() => Date.now()))
        )

        return trigger$.pipe(
          map(() => {
            if (get(JoinStatusModule.query.IsInitialQuery())) {
              return null
            }
            return SendSyncUserMessageCommand()
          })
        )
      }
    })

    domain.effect({
      name: 'Room.OnMessageEffect',
      impl: ({ get }) => {
        const onMessage$ = fromEventPattern<RoomMessage>(chatRoomExtern.onMessage, (_, unsubscribe: () => void) =>
          unsubscribe()
        ).pipe(
          mergeMap((message) => {
            const localRoomId = get(ActiveLocalRoomIdQuery())
            if (message.type === SendType.Text) {
              if (get(messageListDomain.query.HasItemQuery(message.id))) return EMPTY
              message = { ...message, fromInfo: sharedRoomInfo(localRoomId) }
            }
            const messageEvent$ = of(OnMessageEvent(message))

            const textMessageEvent$ = of(message.type === SendType.Text ? OnTextMessageEvent(message) : null)

            const messageCommand$ = (() => {
              switch (message.type) {
                case SendType.SyncUser: {
                  const selfUser = get(SelfUserQuery())
                  const localRoomId = get(ActiveLocalRoomIdQuery())

                  // If a new user joins after the current user has entered the room, a join log message needs to be created.
                  const existUser = get(UserListQuery()).find((user) => user.userId === message.userId)
                  const isNewJoinUser = !existUser && message.joinTime > selfUser.joinTime
                  const promptBody = `"${message.username}" joined the chat`
                  const shouldCreateJoinPrompt =
                    isNewJoinUser &&
                    canCreatePromptMessage(get, message.userId, promptBody, localRoomId) &&
                    canPassPresencePromptCooldown(get, message.userId, localRoomId)

                  return of(
                    UpdateUserListCommand({ type: 'create', user: message }),
                    shouldCreateJoinPrompt
                      ? messageListDomain.command.CreateItemCommand({
                          ...message,
                          id: nanoid(),
                          body: promptBody,
                          type: MessageType.Prompt,
                          receiveTime: Date.now(),
                          localRoomId
                        })
                      : null,
                    shouldCreateJoinPrompt ? MarkPresencePromptCommand({ userId: message.userId, localRoomId }) : null
                  )
                }

                // A domain can include independently operated origins. Local history stays on its source origin.
                case SendType.SyncHistory:
                  return EMPTY

                case SendType.Text:
                  return of(
                    messageListDomain.command.CreateItemCommand({
                      ...message,
                      type: MessageType.Normal,
                      roomScope: 'local',
                      localRoomId: get(ActiveLocalRoomIdQuery()),
                      receiveTime: Date.now(),
                      likeUsers: [],
                      hateUsers: [],
                      atUsers: message.atUsers ?? [],
                      reply: message.reply,
                      fromInfo: message.fromInfo
                    })
                  )
                case SendType.Like:
                case SendType.Hate: {
                  if (!get(messageListDomain.query.HasItemQuery(message.id))) {
                    return EMPTY
                  }
                  const _message = get(messageListDomain.query.ItemQuery(message.id)) as NormalMessage
                  if (
                    _message.type !== MessageType.Normal ||
                    (_message.localRoomId ?? getCurrentDomainRoomId()) !== localRoomId
                  )
                    return EMPTY
                  const type = message.type === 'Like' ? 'likeUsers' : 'hateUsers'
                  return of(
                    messageListDomain.command.UpdateItemCommand({
                      ..._message,
                      receiveTime: Date.now(),
                      [type]: desert(
                        _message[type],
                        {
                          userId: message.userId,
                          username: message.username,
                          userAvatar: message.userAvatar
                        },
                        'userId'
                      )
                    })
                  )
                }
                case SendType.Typing: {
                  const typingUsers = get(TypingUsersState())
                  const newTypingUsers = new Set(typingUsers)
                  if (message.isTyping) {
                    newTypingUsers.add(message.userId)
                  } else {
                    newTypingUsers.delete(message.userId)
                  }
                  return of(UpdateTypingUsersCommand(newTypingUsers))
                }
                case SendType.Away: {
                  const awayUsers = get(AwayUsersState())
                  const newAwayUsers = new Set(awayUsers)
                  if (message.isAway) {
                    newAwayUsers.add(message.userId)
                  } else {
                    newAwayUsers.delete(message.userId)
                  }
                  return of(UpdateAwayUsersCommand(newAwayUsers))
                }
                default:
                  console.warn('Unsupported message type', message)
                  return EMPTY
              }
            })()

            return merge(messageEvent$, textMessageEvent$, messageCommand$)
          })
        )
        return onMessage$
      }
    })

    domain.effect({
      name: 'Room.OnLeaveRoomEffect',
      impl: ({ get }) => {
        const onLeaveRoom$ = fromEventPattern<string>(chatRoomExtern.onLeaveRoom, (_, unsubscribe: () => void) =>
          unsubscribe()
        ).pipe(
          map((peerId) => {
            if (get(JoinStatusModule.query.IsInitialQuery())) {
              return null
            }
            // console.log('onLeaveRoom', peerId)

            const existUser = get(UserListQuery()).find((user) => user.peerIds.includes(peerId))

            if (existUser) {
              const promptBody = `"${existUser.username}" left the chat`
              const localRoomId = get(ActiveLocalRoomIdQuery())
              const shouldCreateLeavePrompt =
                existUser.peerIds.length === 1 &&
                canCreatePromptMessage(get, existUser.userId, promptBody, localRoomId) &&
                canPassPresencePromptCooldown(get, existUser.userId, localRoomId)
              return [
                UpdateUserListCommand({ type: 'delete', user: { ...existUser, peerId } }),
                shouldCreateLeavePrompt
                  ? messageListDomain.command.CreateItemCommand({
                      ...existUser,
                      id: nanoid(),
                      body: promptBody,
                      type: MessageType.Prompt,
                      sendTime: Date.now(),
                      receiveTime: Date.now(),
                      localRoomId
                    })
                  : null,
                shouldCreateLeavePrompt ? MarkPresencePromptCommand({ userId: existUser.userId, localRoomId }) : null,
                OnLeaveRoomEvent(peerId)
              ]
            } else {
              return [OnLeaveRoomEvent(peerId)]
            }
          })
        )
        return onLeaveRoom$
      }
    })

    domain.effect({
      name: 'Room.OnStatusEffect',
      impl: () =>
        fromEventPattern<RoomStatus>(chatRoomExtern.onStatus, (_, off: () => void) => off()).pipe(
          map((status) => [
            SetConnectionStateCommand(status),
            status === 'joined' || status === 'peer-ready'
              ? JoinStatusModule.command.SetFinishedCommand()
              : JoinStatusModule.command.SetInitialCommand()
          ])
        )
    })

    domain.effect({
      name: 'Room.OnErrorEffect',
      impl: () => fromEventPattern<Error>(chatRoomExtern.onError, (_, off: () => void) => off()).pipe(map(OnErrorEvent))
    })

    return {
      query: {
        PeerIdQuery,
        UserListQuery,
        ConnectionStateQuery,
        JoinIsFinishedQuery,
        ActiveLocalRoomIdQuery,
        RoomScopeQuery,
        ReplyTargetQuery,
        TypingUsersQuery,
        AwayUsersQuery
      },
      command: {
        JoinRoomCommand,
        LeaveRoomCommand,
        SwitchRoomScopeCommand,
        RouteToRoomCommand,
        SetReplyTargetCommand,
        ClearReplyTargetCommand,
        SendTextMessageCommand,
        SendLikeMessageCommand,
        SendHateMessageCommand,
        SendSyncUserMessageCommand,
        SendTypingMessageCommand,
        SendAwayMessageCommand
      },
      event: {
        SendTextMessageEvent,
        SendLikeMessageEvent,
        SendHateMessageEvent,
        SendSyncUserMessageEvent,
        SendTypingMessageEvent,
        SendAwayMessageEvent,
        JoinRoomEvent,
        SelfJoinRoomEvent,
        LeaveRoomEvent,
        SelfLeaveRoomEvent,
        OnMessageEvent,
        OnTextMessageEvent,
        OnJoinRoomEvent,
        OnLeaveRoomEvent,
        OnErrorEvent
      }
    }
  }
})

export default ChatRoomDomain
