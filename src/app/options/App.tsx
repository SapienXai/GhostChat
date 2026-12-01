import {
  BellIcon,
  GhostIcon,
  InfoIcon,
  MapPinIcon,
  MonitorIcon,
  Settings2Icon,
  ShieldIcon,
  UserRoundIcon
} from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import { Toaster } from 'sonner'
import { useRemeshDomain, useRemeshQuery } from 'remesh-react'
import UserInfoDomain from '@/domain/UserInfo'
import useExtensionTheme from '@/hooks/useExtensionTheme'
import Link from '@/components/link'
import RoomFallback from './components/room-fallback'
import ProfileForm from './components/profile-form'
import VersionLink from './components/version-link'

const PrivateNetwork = lazy(() => import('./components/private-network'))

const sections = [
  ['profile', 'Profile', UserRoundIcon],
  ['appearance', 'Appearance', MonitorIcon],
  ['notifications', 'Chat & notifications', BellIcon],
  ['privacy', 'Privacy', ShieldIcon],
  ['advanced', 'Advanced', Settings2Icon],
  ['about', 'About', InfoIcon]
] as const

export default function App() {
  const userInfoDomain = useRemeshDomain(UserInfoDomain())
  const userInfo = useRemeshQuery(userInfoDomain.query.UserInfoQuery())
  const theme = useExtensionTheme(userInfo?.themeMode)
  const [privateNetworkOpen, setPrivateNetworkOpen] = useState(false)

  return (
    <div className={theme}>
      <div className="gc-page min-h-dvh font-sans">
        <main className="mx-auto w-full max-w-5xl px-3.5 pb-12 pt-6 sm:px-8 sm:pt-12">
          <header className="mb-6 flex items-center gap-3 sm:mb-8">
            <span className="gc-icon-tile grid size-11 shrink-0 place-items-center rounded-[14px]">
              <GhostIcon className="size-5" aria-hidden="true" />
            </span>
            <h1 className="min-w-0 flex-1 text-xl font-semibold tracking-tight sm:text-2xl">GhostChat settings</h1>
            <a
              href="nearby.html"
              className="gc-rail-button inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold"
            >
              <MapPinIcon className="size-4" aria-hidden="true" /> Nearby
            </a>
          </header>
          <div className="grid gap-5 sm:grid-cols-[11rem_minmax(0,1fr)]">
            <nav aria-label="Settings sections" className="gc-surface h-fit rounded-xl border p-1.5 sm:sticky sm:top-5">
              <ul className="grid grid-cols-2 gap-0.5 sm:grid-cols-1">
                {sections.map(([id, name, Icon]) => (
                  <li key={id}>
                    <a
                      href={`#settings-${id}`}
                      className="gc-rail-button flex min-h-9 items-center gap-2 rounded-lg px-2 text-xs font-semibold"
                    >
                      <Icon className="size-4 shrink-0" aria-hidden="true" />
                      {name}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
            <div className="min-w-0">
              <RoomFallback />
              <ProfileForm />
              <details
                id="settings-advanced"
                className="gc-surface mt-4 rounded-xl border p-4"
                onToggle={(event) => setPrivateNetworkOpen(event.currentTarget.open)}
              >
                <summary className="cursor-pointer text-sm font-semibold">Experimental private network</summary>
                {privateNetworkOpen && (
                  <Suspense
                    fallback={
                      <p className="mt-3 text-sm" role="status">
                        Loading private network settings
                      </p>
                    }
                  >
                    <PrivateNetwork />
                  </Suspense>
                )}
              </details>
              <section
                id="settings-about"
                aria-labelledby="about-ghostchat"
                className="gc-surface mt-4 rounded-xl border p-4"
              >
                <h2 id="about-ghostchat" className="text-sm font-semibold">
                  About
                </h2>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <VersionLink />
                  <Link
                    href="https://github.com/SapienXai/GhostChat"
                    className="text-xs font-medium text-sky-800 dark:text-sky-300"
                  >
                    GitHub
                  </Link>
                </div>
              </section>
            </div>
          </div>
        </main>
        <Toaster richColors theme={theme} position="top-center" />
      </div>
    </div>
  )
}
