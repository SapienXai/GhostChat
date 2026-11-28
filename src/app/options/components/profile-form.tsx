import * as v from 'valibot'
import { useForm } from 'react-hook-form'
import { valibotResolver } from '@hookform/resolvers/valibot'
import { useRemeshDomain, useRemeshQuery, useRemeshSend } from 'remesh-react'
import { nanoid } from 'nanoid'
import { useEffect, type FC } from 'react'
import AvatarSelect from './avatar-select'
import { Button } from '@/components/ui/button'
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import UserInfoDomain, { type UserInfo } from '@/domain/UserInfo'
import { cn, generateRandomAvatar } from '@/utils'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Label } from '@/components/ui/label'
import { RefreshCcwIcon } from 'lucide-react'
import { MAX_AVATAR_SIZE } from '@/constants/config'
import { ToastImpl } from '@/domain/impls/Toast'
import { Checkbox } from '@/components/ui/checkbox'
import Link from '@/components/link'

const defaultUserInfo: UserInfo = {
  id: nanoid(),
  name: '',
  avatar: '',
  createTime: Date.now(),
  themeMode: 'light',
  danmakuEnabled: true,
  shareDomainActivity: false,
  notificationEnabled: true,
  notificationType: 'at'
}

const formSchema = v.object({
  id: v.string(),
  // Pure numeric strings will be converted to number
  // Issues: https://github.com/unjs/unstorage/issues/277
  createTime: v.number(),
  name: v.pipe(
    v.string(),
    v.trim(),
    v.minBytes(1, 'Please enter your username.'),
    v.maxBytes(20, 'Your username cannot exceed 20 bytes.')
  ),
  avatar: v.pipe(v.string(), v.maxBytes(8 * 1024, 'Your avatar cannot exceed 8kb.')),
  themeMode: v.pipe(
    v.string(),
    v.union([v.literal('system'), v.literal('light'), v.literal('dark')], 'Please select extension theme mode.')
  ),
  danmakuEnabled: v.boolean(),
  shareDomainActivity: v.optional(v.boolean(), false),
  notificationEnabled: v.boolean(),
  notificationType: v.pipe(v.string(), v.union([v.literal('all'), v.literal('at')], 'Please select notification type.'))
})
const ProfileForm: FC = () => {
  const send = useRemeshSend()
  const toast = ToastImpl.value

  const userInfoDomain = useRemeshDomain(UserInfoDomain())
  const userInfo = useRemeshQuery(userInfoDomain.query.UserInfoQuery())

  const form = useForm({
    resolver: valibotResolver(formSchema),
    defaultValues: userInfo ?? defaultUserInfo
  })

  const notificationsEnabled = form.watch('notificationEnabled')

  // Update defaultValues
  useEffect(() => {
    userInfo && form.reset({ ...userInfo, shareDomainActivity: userInfo.shareDomainActivity ?? false })
  }, [userInfo, form])

  const handleSubmit = (userInfo: UserInfo) => {
    send(userInfoDomain.command.UpdateUserInfoCommand(userInfo))
    toast.success('Saved successfully!')
  }

  const handleWarning = (error: Error) => {
    toast.warning(error.message)
  }

  const handleError = (error: Error) => {
    toast.error(error.message)
  }

  const handleRefreshAvatar = async () => {
    try {
      form.setValue('avatar', await generateRandomAvatar(MAX_AVATAR_SIZE))
    } catch (error) {
      handleError(error as Error)
    }
  }

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(handleSubmit)} autoComplete="off" className="grid gap-5">
        <fieldset className="min-w-0 space-y-4 rounded-xl border border-slate-200 bg-white px-4 pb-4 pt-2 dark:border-slate-800 dark:bg-slate-900">
          <legend className="px-1 text-sm font-semibold">Profile</legend>
          <FormField
            control={form.control}
            name="avatar"
            render={({ field }) => (
              <FormItem>
                <FormControl>
                  <div className="flex items-center gap-3">
                    <AvatarSelect
                      compressSize={MAX_AVATAR_SIZE}
                      onError={handleError}
                      onWarning={handleWarning}
                      className="size-12 border border-slate-300 dark:border-slate-700"
                      {...field}
                    ></AvatarSelect>
                    <Button type="button" size="xs" variant="outline" onClick={handleRefreshAvatar}>
                      <RefreshCcwIcon size={14} />
                      Random avatar
                    </Button>
                  </div>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />

          <FormField
            control={form.control}
            name="name"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="font-semibold">Username</FormLabel>
                <FormControl>
                  <Input placeholder="Please enter your username" {...field} />
                </FormControl>
                <FormDescription>This is your public display name.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        </fieldset>
        <fieldset className="min-w-0 space-y-4 rounded-xl border border-slate-200 bg-white px-4 pb-4 pt-2 dark:border-slate-800 dark:bg-slate-900">
          <legend className="px-1 text-sm font-semibold">Appearance</legend>
          <FormField
            control={form.control}
            name="themeMode"
            render={({ field }) => (
              <FormItem>
                <FormLabel className="font-semibold">Theme Mode</FormLabel>
                <FormControl>
                  <RadioGroup
                    className="flex flex-wrap gap-x-4 gap-y-2"
                    onValueChange={field.onChange}
                    value={field.value}
                  >
                    <div className="flex items-center space-x-2">
                      <RadioGroupItem value="system" id="system" />
                      <Label className="cursor-pointer" htmlFor="system">
                        System
                      </Label>
                    </div>
                    <div className="flex items-center space-x-2">
                      <RadioGroupItem value="light" id="light" />
                      <Label className="cursor-pointer" htmlFor="light">
                        Light
                      </Label>
                    </div>
                    <div className="flex items-center space-x-2">
                      <RadioGroupItem value="dark" id="dark" />
                      <Label className="cursor-pointer" htmlFor="dark">
                        Dark
                      </Label>
                    </div>
                  </RadioGroup>
                </FormControl>
                <FormDescription>System follows your device’s appearance.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        </fieldset>
        <fieldset className="min-w-0 space-y-4 rounded-xl border border-slate-200 bg-white px-4 pb-4 pt-2 dark:border-slate-800 dark:bg-slate-900">
          <legend className="px-1 text-sm font-semibold">Chat & notifications</legend>
          <FormField
            control={form.control}
            name="notificationType"
            render={({ field }) => (
              <FormItem>
                <FormField
                  control={form.control}
                  name="notificationEnabled"
                  render={({ field }) => (
                    <FormItem>
                      <FormControl>
                        <div className="flex items-center space-x-2">
                          <Checkbox
                            defaultChecked={false}
                            id="enable-notification"
                            onCheckedChange={field.onChange}
                            checked={field.value}
                          />
                          <FormLabel className="cursor-pointer font-semibold" htmlFor="enable-notification">
                            Desktop notifications
                          </FormLabel>
                        </div>
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormControl className="pl-6">
                  <RadioGroup
                    disabled={!notificationsEnabled}
                    className="flex flex-wrap gap-x-4 gap-y-2"
                    onValueChange={field.onChange}
                    value={field.value}
                  >
                    <div className="flex items-center space-x-2">
                      <RadioGroupItem value="all" id="all" />
                      <Label
                        className={cn('cursor-pointer', !notificationsEnabled && 'cursor-not-allowed opacity-50')}
                        htmlFor="all"
                      >
                        All messages
                      </Label>
                    </div>
                    <div className="flex items-center space-x-2">
                      <RadioGroupItem value="at" id="at" />
                      <Label
                        className={cn('cursor-pointer', !notificationsEnabled && 'cursor-not-allowed opacity-50')}
                        htmlFor="at"
                      >
                        Mentions and replies
                      </Label>
                    </div>
                  </RadioGroup>
                </FormControl>
                <FormDescription>Enabling this option will display desktop notifications for messages.</FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="danmakuEnabled"
            render={({ field }) => (
              <FormItem>
                <FormControl>
                  <div className="flex items-center space-x-2">
                    <Checkbox
                      defaultChecked={false}
                      id="enable-danmaku"
                      onCheckedChange={field.onChange}
                      checked={field.value}
                    />
                    <FormLabel className="cursor-pointer font-semibold" htmlFor="enable-danmaku">
                      Enable Danmaku
                    </FormLabel>
                  </div>
                </FormControl>
                <FormDescription>
                  Enabling this option will display scrolling messages on the website.
                  <Link className="ml-2 text-primary" href="https://en.wikipedia.org/wiki/Danmaku_subtitling">
                    Wikipedia
                  </Link>
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
        </fieldset>
        <fieldset className="min-w-0 space-y-4 rounded-xl border border-slate-200 bg-white px-4 pb-4 pt-2 dark:border-slate-800 dark:bg-slate-900">
          <legend className="px-1 text-sm font-semibold">Privacy</legend>
          <FormField
            control={form.control}
            name="shareDomainActivity"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center space-x-2">
                  <FormControl>
                    <Checkbox
                      id="share-domain-activity"
                      checked={field.value ?? false}
                      onCheckedChange={field.onChange}
                    />
                  </FormControl>
                  <FormLabel htmlFor="share-domain-activity">Share site activity in Global</FormLabel>
                </div>
                <FormDescription>
                  Share this site’s origin in discovery and copy new Local messages to Global. The page path, query and
                  fragment are omitted.
                </FormDescription>
              </FormItem>
            )}
          />
        </fieldset>
        <Button
          className="w-fit bg-sky-800 px-5 text-white hover:bg-sky-900 dark:bg-sky-200 dark:text-slate-950 dark:hover:bg-sky-100"
          type="submit"
        >
          Save
        </Button>
      </form>
    </Form>
  )
}

ProfileForm.displayName = 'ProfileForm'

export default ProfileForm
