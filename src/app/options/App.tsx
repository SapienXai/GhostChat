import { GhostIcon } from 'lucide-react'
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

export default function App() {
  const userInfoDomain = useRemeshDomain(UserInfoDomain())
  const userInfo = useRemeshQuery(userInfoDomain.query.UserInfoQuery())
  const theme = useExtensionTheme(userInfo?.themeMode)
  const [privateNetworkOpen, setPrivateNetworkOpen] = useState(false)

  return (
    <div className={theme}>
      <div className="min-h-dvh bg-slate-50 font-sans text-slate-900 dark:bg-slate-950 dark:text-slate-100">
        <main className="mx-auto w-full max-w-2xl px-4 pb-10 pt-8 sm:px-8 sm:pt-12">
          <header className="mb-6 flex items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200">
              <GhostIcon className="size-5" aria-hidden="true" />
            </span>
            <h1 className="flex-1 text-2xl font-semibold tracking-tight">GhostChat settings</h1>
            <a
              href="nearby.html"
              className="text-sm font-medium text-sky-800 underline-offset-4 hover:underline dark:text-sky-300"
            >
              Nearby
            </a>
          </header>
          <RoomFallback />
          <ProfileForm />
          <details
            className="mt-6 border-t border-slate-200 pt-4 dark:border-slate-800"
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
            aria-labelledby="about-ghostchat"
            className="mt-6 border-t border-slate-200 pt-4 dark:border-slate-800"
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
        </main>
        <Toaster richColors theme={theme} position="top-center" />
      </div>
    </div>
  )
}
