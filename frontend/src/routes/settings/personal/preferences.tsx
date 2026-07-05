import { useEffect, useState } from 'react'
import { createRoute, redirect } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { rootRoute } from '../../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import { NotYetAvailableBanner } from '@/components/NotYetAvailable'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import {
  useGetUserPreferences,
  useUpdateUserPreferences,
  getGetUserPreferencesQueryKey,
} from '@/generated/user-preferences/user-preferences'
import { DefaultPage, DateFormat, NumberFormat } from '@/generated/models'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export const settingsPersonalPreferencesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/personal/preferences',
  beforeLoad: ({
    context,
    location,
  }: {
    context: { auth: AuthContextValue }
    location: { href: string }
  }) => {
    if (!context.auth.isAuthenticated)
      throw redirect({ to: '/login', search: { redirect: location.href } })
    if (context.auth.mustChangePassword) throw redirect({ to: '/change-password' })
  },
  component: PreferencesTabPage,
})

const DEFAULT_PAGE_LABELS: Record<DefaultPage, string> = {
  overview: 'Overview',
  transactions: 'Transactions',
  accounts: 'Accounts',
  cards: 'Cards',
  connections: 'Connections',
  alarms: 'Alarms',
  notifiers: 'Notifiers',
  direct_debits: 'Direct debits',
  standing_orders: 'Standing orders',
}

const DATE_FORMAT_LABELS: Record<DateFormat, string> = {
  iso: 'YYYY-MM-DD',
  uk: 'DD/MM/YYYY',
  us: 'MM/DD/YYYY',
}

const NUMBER_FORMAT_LABELS: Record<NumberFormat, string> = {
  comma_group_period_decimal: '1,234.56',
  period_group_comma_decimal: '1.234,56',
  space_group_period_decimal: '1 234.56',
}

function PreferencesTabPage() {
  const queryClient = useQueryClient()
  const { data: result, isLoading } = useGetUserPreferences()
  const preferences = result?.status === 200 ? result.data : undefined

  const [currency, setCurrency] = useState('')
  const [defaultPage, setDefaultPage] = useState<DefaultPage>(DefaultPage.overview)
  const [dateFormat, setDateFormat] = useState<DateFormat>(DateFormat.iso)
  const [numberFormat, setNumberFormat] = useState<NumberFormat>(
    NumberFormat.comma_group_period_decimal,
  )
  const [hydrated, setHydrated] = useState(false)

  useEffect(() => {
    if (preferences && !hydrated) {
      setCurrency(preferences.currency)
      setDefaultPage(preferences.default_page)
      setDateFormat(preferences.date_format)
      setNumberFormat(preferences.number_format)
      setHydrated(true)
    }
  }, [preferences, hydrated])

  const saveMutation = useUpdateUserPreferences({
    mutation: {
      onSuccess: (res) => {
        if (res.status === 200) {
          toast.success('Preferences saved')
          queryClient.invalidateQueries({ queryKey: getGetUserPreferencesQueryKey() })
        } else {
          toast.error('Failed to save preferences')
        }
      },
      onError: () => toast.error('Failed to save preferences'),
    },
  })

  function handleSave(e: React.FormEvent) {
    e.preventDefault()
    saveMutation.mutate({
      data: {
        currency: currency.toUpperCase(),
        default_page: defaultPage,
        date_format: dateFormat,
        number_format: numberFormat,
      },
    })
  }

  return (
    <AppShell>
      <div className="p-6 max-w-2xl mx-auto space-y-8">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Settings</h2>
          <p className="mt-1 text-muted-foreground">Manage your personal account settings.</p>
        </div>
        <SettingsTabs section="personal" />

        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Preferences</h2>
          <p className="mt-1 text-muted-foreground">Display and formatting preferences.</p>
        </div>

        <NotYetAvailableBanner phaseRef="Phase I.2">
          These are stored and shown back to you here, but not yet applied elsewhere in the app —
          dates/numbers throughout the UI don't yet honor your chosen format, and "default page"
          doesn't yet redirect on login.
        </NotYetAvailableBanner>

        <Card>
          <CardHeader className="border-b">
            <CardTitle>Display preferences</CardTitle>
          </CardHeader>
          <CardContent className="pt-6">
            {isLoading ? (
              <p className="text-muted-foreground">Loading…</p>
            ) : (
              <form onSubmit={handleSave} className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="currency">Currency (ISO 4217)</Label>
                    <Input
                      id="currency"
                      value={currency}
                      maxLength={3}
                      onChange={(e) => setCurrency(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="default-page">Default page</Label>
                    <Select
                      value={defaultPage}
                      onValueChange={(v) => setDefaultPage(v as DefaultPage)}
                    >
                      <SelectTrigger id="default-page" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.values(DefaultPage).map((p) => (
                          <SelectItem key={p} value={p}>
                            {DEFAULT_PAGE_LABELS[p]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="date-format">Date format</Label>
                    <Select value={dateFormat} onValueChange={(v) => setDateFormat(v as DateFormat)}>
                      <SelectTrigger id="date-format" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.values(DateFormat).map((f) => (
                          <SelectItem key={f} value={f}>
                            {DATE_FORMAT_LABELS[f]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="number-format">Number format</Label>
                    <Select
                      value={numberFormat}
                      onValueChange={(v) => setNumberFormat(v as NumberFormat)}
                    >
                      <SelectTrigger id="number-format" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.values(NumberFormat).map((f) => (
                          <SelectItem key={f} value={f}>
                            {NUMBER_FORMAT_LABELS[f]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="pt-2">
                  <Button type="submit" disabled={saveMutation.isPending}>
                    {saveMutation.isPending ? 'Saving…' : 'Save changes'}
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}
