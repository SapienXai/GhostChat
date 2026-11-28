import type { Ref } from 'react'
import { type ChangeEvent } from 'react'
import { ImagePlusIcon } from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Label } from '@/components/ui/label'
import { blobToBase64, cn, compressImage } from '@/utils'

export interface AvatarSelectProps {
  value?: string
  className?: string
  disabled?: boolean
  compressSize?: number
  onSuccess?: (blob: string) => void
  onWarning?: (error: Error) => void
  onError?: (error: Error) => void
  onChange?: (src: string) => void
}

const AvatarSelect = ({
  ref,
  onChange,
  value,
  onError,
  onWarning,
  onSuccess,
  className,
  compressSize = 8 * 1024,
  disabled
}: AvatarSelectProps & { ref?: Ref<HTMLInputElement | null> }) => {
  const handleChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) {
      if (!/image\/(png|jpeg|webp)/.test(file.type)) {
        onWarning?.(new Error('Only PNG, JPEG and WebP image are supported.'))
        return
      }

      try {
        /**
         * In chrome storage.sync, each key-value pair supports a maximum storage of 8kb
         * and all key-value pairs support a maximum storage of 100kb.
         */
        const blob = await compressImage({ input: file, targetSize: compressSize, outputType: 'image/webp' })
        const base64 = await blobToBase64(blob)
        onSuccess?.(base64)
        onChange?.(base64)
      } catch (error) {
        onError?.(error as Error)
      }
    }
  }
  return (
    <Label className="relative block w-fit">
      <input
        ref={ref}
        aria-label="Upload avatar"
        className="peer sr-only"
        disabled={disabled}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={handleChange}
      />

      <Avatar
        className={cn(
          'group h-24 w-24 cursor-pointer border-4 border-white transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background',
          {
            'cursor-not-allowed': disabled,
            'opacity-50': disabled
          },
          className
        )}
      >
        <AvatarImage
          src={value}
          className={cn('size-full transition-all duration-200', value && !disabled && 'group-hover:blur-[1.5px]')}
          alt="avatar"
        />
        <AvatarFallback>
          <ImagePlusIcon size={30} className="text-slate-400 group-hover:text-slate-500" />
        </AvatarFallback>
        {value && (
          <div
            className={cn(
              'pointer-events-none absolute inset-0 grid place-items-center bg-black/20 opacity-0 transition-opacity duration-200',
              !disabled && 'group-hover:opacity-100'
            )}
          >
            <ImagePlusIcon size={30} className="text-white drop-shadow-sm" />
          </div>
        )}
      </Avatar>
    </Label>
  )
}
AvatarSelect.displayName = 'AvatarSelect'

export default AvatarSelect
