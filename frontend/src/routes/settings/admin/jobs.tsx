import { createRoute, redirect } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { rootRoute } from '../../__root'
import { AppShell } from '@/components/layout/AppShell'
import { SettingsTabs } from '@/components/layout/SettingsTabs'
import type { AuthContextValue } from '@/features/auth/AuthProvider'
import {
  useListAdminJobs,
  useTriggerDetectRecurrence,
  useTriggerEvaluateAlarms,
  useTriggerSyncAllConnections,
  useTriggerRunDataRetentionJobs,
  getListAdminJobsQueryKey,
} from '@/generated/admin/admin'
import { Card, CardContent, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

export const settingsAdminJobsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings/admin/jobs',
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
    if (!context.auth.isSuperadmin) throw redirect({ to: '/settings/personal' })
  },
  component: JobsTabPage,
})

const JOB_LABELS: Record<string, string> = {
  sync_all_connections: 'Sync all connections',
  evaluate_all_alarms: 'Evaluate all alarms',
  detect_recurrence: 'Detect recurrence',
  run_data_retention_jobs: 'Run data retention',
}

function JobsTabPage() {
  const queryClient = useQueryClient()
  const { data: result, isLoading } = useListAdminJobs()
  const jobs = result?.status === 200 ? result.data.jobs : []

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: getListAdminJobsQueryKey() })
  }

  const triggerDetectRecurrence = useTriggerDetectRecurrence({
    mutation: {
      onSuccess: () => {
        toast.success('Recurrence detection queued')
        invalidate()
      },
      onError: () => toast.error('Failed to trigger recurrence detection'),
    },
  })
  const triggerEvaluateAlarms = useTriggerEvaluateAlarms({
    mutation: {
      onSuccess: () => {
        toast.success('Alarm evaluation queued')
        invalidate()
      },
      onError: () => toast.error('Failed to trigger alarm evaluation'),
    },
  })
  const triggerSyncAllConnections = useTriggerSyncAllConnections({
    mutation: {
      onSuccess: () => {
        toast.success('Sync all connections queued')
        invalidate()
      },
      onError: () => toast.error('Failed to trigger sync'),
    },
  })
  const triggerRunDataRetentionJobs = useTriggerRunDataRetentionJobs({
    mutation: {
      onSuccess: () => {
        toast.success('Data retention run queued')
        invalidate()
      },
      onError: () => toast.error('Failed to trigger data retention'),
    },
  })

  const TRIGGERS: Record<string, { mutate: () => void; isPending: boolean }> = {
    sync_all_connections: {
      mutate: () => triggerSyncAllConnections.mutate(),
      isPending: triggerSyncAllConnections.isPending,
    },
    evaluate_all_alarms: {
      mutate: () => triggerEvaluateAlarms.mutate(),
      isPending: triggerEvaluateAlarms.isPending,
    },
    detect_recurrence: {
      mutate: () => triggerDetectRecurrence.mutate(),
      isPending: triggerDetectRecurrence.isPending,
    },
    run_data_retention_jobs: {
      mutate: () => triggerRunDataRetentionJobs.mutate(),
      isPending: triggerRunDataRetentionJobs.isPending,
    },
  }

  return (
    <AppShell>
      <div className="p-6 max-w-4xl mx-auto space-y-6">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Settings</h2>
          <p className="mt-1 text-muted-foreground">
            Instance-wide administration (Superadmin only).
          </p>
        </div>
        <SettingsTabs section="admin" />

        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-foreground">Jobs</h2>
          <p className="mt-1 text-muted-foreground">
            Background job schedule, last-run status, and manual triggers.
          </p>
        </div>

        <Card>
          <CardContent className="p-4 space-y-3">
            <CardTitle className="text-base">Scheduled jobs</CardTitle>
            {isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : (
              <div className="divide-y divide-border rounded-lg border border-border">
                {jobs.map((job) => {
                  const trigger = TRIGGERS[job.name]
                  return (
                    <div
                      key={job.name}
                      className="flex flex-wrap items-center justify-between gap-3 p-3"
                    >
                      <div>
                        <p className="font-medium text-foreground">
                          {JOB_LABELS[job.name] ?? job.name}
                        </p>
                        <p className="text-xs text-muted-foreground font-mono">{job.cron}</p>
                        {job.last_run_at ? (
                          <p className="mt-1 text-xs text-muted-foreground">
                            Last run {new Date(job.last_run_at).toLocaleString()}
                            {job.last_error ? ` — ${job.last_error}` : ''}
                          </p>
                        ) : (
                          <p className="mt-1 text-xs text-muted-foreground">Never run</p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {job.last_status && (
                          <Badge variant={job.last_status === 'success' ? 'default' : 'outline'}>
                            {job.last_status}
                          </Badge>
                        )}
                        {trigger && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={trigger.mutate}
                            disabled={trigger.isPending}
                          >
                            {trigger.isPending ? 'Queuing…' : 'Run now'}
                          </Button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}
