import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MAX_AVATAR_SIZE } from '@/constants/config'
import type { UserInfo } from '@/domain/UserInfo'
import UserInfoDomain from '@/domain/UserInfo'
import { generateRandomAvatar, generateRandomName, getTextByteSize } from '@/utils'
import { Dice5Icon, GhostIcon } from 'lucide-react'
import { nanoid } from 'nanoid'
import { useEffect, useState, type FormEvent } from 'react'
import { useRemeshDomain, useRemeshSend } from 'remesh-react'

export default function Setup({ hostname }: { hostname: string }) {
  const send = useRemeshSend()
  const userInfoDomain = useRemeshDomain(UserInfoDomain())
  const [name, setName] = useState(generateRandomName)
  const [avatar, setAvatar] = useState('')
  const [avatarError, setAvatarError] = useState(false)
  const [nameError, setNameError] = useState(false)

  useEffect(() => {
    let current = true
    void generateRandomAvatar(MAX_AVATAR_SIZE)
      .then((value) => {
        if (current) setAvatar(value)
      })
      .catch(() => {
        if (current) setAvatarError(true)
      })
    return () => {
      current = false
    }
  }, [])

  const shuffleProfile = async () => {
    setName(generateRandomName())
    setNameError(false)
    setAvatarError(false)
    try {
      setAvatar(await generateRandomAvatar(MAX_AVATAR_SIZE))
    } catch {
      setAvatarError(true)
    }
  }

  const join = (event: FormEvent) => {
    event.preventDefault()
    const username = name.trim()
    if (!username || getTextByteSize(username) > 20) {
      setNameError(true)
      return
    }
    const user: UserInfo = {
      id: nanoid(),
      name: username,
      avatar,
      createTime: Date.now(),
      themeMode: 'light',
      danmakuEnabled: true,
      notificationEnabled: true,
      notificationType: 'all',
      shareDomainActivity: false
    }
    send(userInfoDomain.command.UpdateUserInfoCommand(user))
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <form onSubmit={join} className="mx-auto flex min-h-full max-w-[360px] flex-col justify-center gap-5 p-5">
        <div>
          <div className="mb-4 grid size-9 place-items-center rounded-xl bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200">
            <GhostIcon className="size-5" aria-hidden="true" />
          </div>
          <h1 className="text-xl font-semibold tracking-tight">Chat on this site</h1>
          <p className="mt-1 break-all text-xs font-medium text-sky-800 dark:text-sky-300">{hostname}</p>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            Pick a public name and join this site’s room.
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900">
          <label className="mb-2 block text-xs font-medium" htmlFor="ghostchat-setup-name">
            Display name
          </label>
          <div className="flex items-center gap-2">
            <Avatar className="size-9 shrink-0 bg-sky-100 dark:bg-sky-950">
              <AvatarImage src={avatar || undefined} alt="avatar" />
              <AvatarFallback>{name.trim().at(0) || <GhostIcon className="size-4" />}</AvatarFallback>
            </Avatar>
            <Input
              id="ghostchat-setup-name"
              className="min-w-0 flex-1"
              value={name}
              maxLength={20}
              aria-invalid={nameError}
              aria-describedby={nameError ? 'ghostchat-setup-error' : undefined}
              onChange={(event) => {
                setName(event.target.value)
                setNameError(false)
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-9"
              aria-label="Randomize name and avatar"
              onClick={shuffleProfile}
            >
              <Dice5Icon aria-hidden="true" />
            </Button>
          </div>
          {nameError && (
            <p id="ghostchat-setup-error" className="mt-2 text-xs text-rose-700 dark:text-rose-300">
              Use a name between 1 and 20 bytes.
            </p>
          )}
          {avatarError && (
            <p role="status" className="mt-2 text-xs text-slate-600 dark:text-slate-300">
              Using your initial as an avatar. You can try again or edit it in Settings.
            </p>
          )}
        </div>
        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          People in the room can see your name, avatar and messages. Direct connections may reveal your network address
          to peers. Sharing site activity in Global is off by default.
        </p>
        <Button
          type="submit"
          className="h-10 bg-sky-800 text-white hover:bg-sky-900 dark:bg-sky-200 dark:text-slate-950 dark:hover:bg-sky-100"
        >
          Join Local chat
        </Button>
      </form>
    </div>
  )
}
