import { Globe2Icon } from 'lucide-react'
import { browser } from 'wxt/browser'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import favicons from '@/data/project-favicons.json'
import { normalizeRoomHostname } from '@/utils/roomRouting'

const packagedFavicons = new Set(favicons)

export default function ProjectIcon({ hostname }: { hostname: string }) {
  const domain = normalizeRoomHostname(hostname)
  const icon = packagedFavicons.has(domain) ? `${browser.runtime.getURL('/')}project-icons/${domain}.webp` : undefined

  return (
    <Avatar aria-hidden="true" className="gc-icon-tile size-7 rounded-lg">
      {icon && <AvatarImage src={icon} alt="" className="object-contain p-0.5 dark:bg-violet-100" />}
      <AvatarFallback className="bg-transparent">
        <Globe2Icon className="size-3.5" aria-hidden="true" />
      </AvatarFallback>
    </Avatar>
  )
}
