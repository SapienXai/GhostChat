import '@webcomponents/custom-elements'
import Header from '@/app/content/views/header'
import Footer, { type ComposerHandle, type RoomDraft } from '@/app/content/views/footer'
import Main from '@/app/content/views/main'
import AppButton from '@/app/content/views/app-button'
import AppMain from '@/app/content/views/app-main'
import { useRemeshDomain, useRemeshQuery, useRemeshSend } from 'remesh-react'
import ChatRoomDomain from '@/domain/ChatRoom'
import UserInfoDomain from '@/domain/UserInfo'
import Setup from '@/app/content/views/setup'
import MessageListDomain from '@/domain/MessageList'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Toaster } from 'sonner'

import DanmakuContainer from './components/danmaku-container'
import DanmakuDomain from '@/domain/Danmaku'
import AppStatusDomain from '@/domain/AppStatus'
import { cn } from '@/utils'
import { getCurrentDomainRoomId, GLOBAL_LOBBY_ROOM_ID, parseRoomId, type RoomId } from '@/utils/roomRouting'
import RoomConnection from './components/room-connection'
import useExtensionTheme from '@/hooks/useExtensionTheme'
import VirtualRoomDomain from '@/domain/VirtualRoom'
import useAwayDetection from '@/hooks/useAwayDetection'
import type { MainTab } from '@/app/content/views/main'
import ErrorBoundary from '@/components/error-boundary'
import { Status } from '@/domain/modules/Status'

/**
 * Fix requestAnimationFrame error in jest
 * @see https://github.com/facebook/react/issues/16606
 * @see https://bugzilla.mozilla.org/show_bug.cgi?id=1469304
 */
if (import.meta.env.FIREFOX) {
  window.requestAnimationFrame = window.requestAnimationFrame.bind(window)
}

export default function App() {
  const [connectionSettings, setConnectionSettings] = useState<RoomId>()
  const [activeTab, setActiveTab] = useState<MainTab>('chat')
  const send = useRemeshSend()
  const chatRoomDomain = useRemeshDomain(ChatRoomDomain())
  const virtualRoomDomain = useRemeshDomain(VirtualRoomDomain())
  const userInfoDomain = useRemeshDomain(UserInfoDomain())
  const messageListDomain = useRemeshDomain(MessageListDomain())
  const danmakuDomain = useRemeshDomain(DanmakuDomain())
  const danmakuIsEnabled = useRemeshQuery(danmakuDomain.query.IsEnabledQuery())
  const userInfoSetFinished = useRemeshQuery(userInfoDomain.query.UserInfoSetIsFinishedQuery())
  const messageListLoadFinished = useRemeshQuery(messageListDomain.query.LoadIsFinishedQuery())
  const localHistoryStatus = useRemeshQuery(messageListDomain.query.LoadStatusQuery())
  const globalHistoryStatus = useRemeshQuery(virtualRoomDomain.query.HistoryLoadStatusQuery())
  const scope = useRemeshQuery(chatRoomDomain.query.RoomScopeQuery())
  const localRoomId = useRemeshQuery(chatRoomDomain.query.ActiveLocalRoomIdQuery())
  const historyStatus = scope === 'global' ? globalHistoryStatus : localHistoryStatus
  const historyNotice =
    historyStatus === Status.Failed
      ? 'Chat history unavailable. Reload this page to retry.'
      : historyStatus === Status.Finished
        ? undefined
        : 'Loading chat history…'
  const userInfoLoadFinished = useRemeshQuery(userInfoDomain.query.UserInfoLoadIsFinishedQuery())
  const appStatusDomain = useRemeshDomain(AppStatusDomain())
  const appOpen = useRemeshQuery(appStatusDomain.query.OpenQuery())
  const appStatusLoadIsFinished = useRemeshQuery(appStatusDomain.query.StatusLoadIsFinishedQuery())

  const userInfo = useRemeshQuery(userInfoDomain.query.UserInfoQuery())
  const notUserInfo = userInfoLoadFinished && !userInfoSetFinished
  const joinRequestedRef = useRef({ chat: false, virtual: false })

  const joinRoom = useCallback(() => {
    if (!joinRequestedRef.current.chat) {
      send(chatRoomDomain.command.JoinRoomCommand())
      joinRequestedRef.current.chat = true
    }

    if (!joinRequestedRef.current.virtual) {
      send(virtualRoomDomain.command.JoinRoomCommand())
      joinRequestedRef.current.virtual = true
    }
  }, [chatRoomDomain, send, virtualRoomDomain])

  const leaveRoom = useCallback(() => {
    if (joinRequestedRef.current.chat) {
      send(chatRoomDomain.command.LeaveRoomCommand())
      joinRequestedRef.current.chat = false
    }

    if (joinRequestedRef.current.virtual) {
      send(virtualRoomDomain.command.LeaveRoomCommand())
      joinRequestedRef.current.virtual = false
    }
  }, [chatRoomDomain, send, virtualRoomDomain])

  useEffect(() => {
    if (messageListLoadFinished && userInfoSetFinished) joinRoom()
    return () => leaveRoom()
  }, [joinRoom, leaveRoom, messageListLoadFinished, userInfoSetFinished])

  useEffect(() => {
    danmakuIsEnabled && send(danmakuDomain.command.MountCommand(danmakuContainerRef.current!))
    return () => {
      danmakuIsEnabled && send(danmakuDomain.command.UnmountCommand())
    }
  }, [danmakuIsEnabled])

  useEffect(() => {
    const restoreRoom = (event: PageTransitionEvent) => {
      if (event.persisted && messageListLoadFinished && userInfoSetFinished) joinRoom()
    }
    window.addEventListener('pagehide', leaveRoom)
    window.addEventListener('pageshow', restoreRoom)
    return () => {
      window.removeEventListener('pagehide', leaveRoom)
      window.removeEventListener('pageshow', restoreRoom)
    }
  }, [joinRoom, leaveRoom, messageListLoadFinished, userInfoSetFinished])

  const themeMode = useExtensionTheme(userInfo?.themeMode)
  const roomKey = scope === 'global' ? 'global' : localRoomId
  const localRoom = parseRoomId(localRoomId)
  const connectionRoom =
    scope === 'global'
      ? GLOBAL_LOBBY_ROOM_ID
      : localRoom?.type === 'domain' && localRoom.roomId === getCurrentDomainRoomId()
        ? localRoom.roomId
        : undefined
  const target =
    scope === 'global' ? 'Global lobby' : localRoom?.type === 'domain' ? localRoom.hostname : window.location.hostname
  const composer = useRef<ComposerHandle>(null)
  const drafts = useRef(new Map<string, RoomDraft>())
  let draft = drafts.current.get(roomKey)
  if (!draft) {
    draft = { text: '', mentions: new Map(), images: new Map() }
    drafts.current.set(roomKey, draft)
  }

  const danmakuContainerRef = useRef<HTMLDivElement>(null)

  // Enable away detection when user is in a chat room
  useAwayDetection()

  return (
    <div id="app" className={cn('contents font-sans', themeMode)}>
      {appStatusLoadIsFinished && (
        <>
          <AppMain>
            {notUserInfo ? (
              <Setup hostname={window.location.hostname} />
            ) : userInfoLoadFinished ? (
              <>
                <Header
                  nearby={activeTab === 'nearby'}
                  onConnectionSettings={
                    activeTab !== 'nearby' && connectionRoom
                      ? () =>
                          setConnectionSettings((previous) =>
                            previous === connectionRoom ? undefined : connectionRoom
                          )
                      : undefined
                  }
                />
                {connectionRoom && (
                  <RoomConnection
                    key={connectionRoom}
                    room={connectionRoom}
                    active={appOpen && activeTab === 'chat' && userInfoSetFinished && messageListLoadFinished}
                    show={activeTab !== 'nearby' && connectionSettings === connectionRoom}
                  />
                )}
                <Main
                  activeTab={activeTab}
                  onTabChange={setActiveTab}
                  historyStatus={historyNotice}
                  onUseStarter={(starter) => composer.current?.insertStarter(starter)}
                >
                  <Footer key={`composer:${roomKey}`} ref={composer} draft={draft} target={target} />
                </Main>
              </>
            ) : (
              <p role="status" className="m-4 text-sm">
                Loading GhostChat…
              </p>
            )}
            <Toaster
              richColors
              theme={themeMode}
              offset="70px"
              visibleToasts={1}
              toastOptions={{
                classNames: {
                  toast: 'dark:bg-slate-950 border dark:border-slate-600'
                }
              }}
              position="top-center"
            ></Toaster>
          </AppMain>
          <ErrorBoundary fallback={null}>
            <AppButton></AppButton>
          </ErrorBoundary>
        </>
      )}
      <DanmakuContainer ref={danmakuContainerRef} />
    </div>
  )
}
