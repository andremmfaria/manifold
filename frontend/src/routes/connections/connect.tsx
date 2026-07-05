import { createRoute, useSearch } from '@tanstack/react-router'
import { rootRoute } from '../__root'
import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { CheckCircle2, XCircle } from 'lucide-react'
import { AppShell } from '@/components/layout/AppShell'
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { useListProviders } from '@/generated/providers/providers'
import { listConnectionSyncRuns } from '@/generated/connections/connections'
import type { ProviderTypeResponse } from '@/generated/models'
import {
  useCreateConnection,
  useOAuthStart,
  useSyncConnection,
  useImportConnectionJson,
} from '@/features/connections/useConnections'
import { JsonImportDropzone } from '@/features/connections/JsonImportDropzone'
import {
  AuthCredentialFields,
  buildCredentials,
  EMPTY_CREDENTIALS,
  type AuthMode,
  type CredentialState,
} from '@/features/connections/AuthCredentialFields'

// OAuth step-2 return (slice-3 F3, plan §8 Phase 4): the comp shows a spinner step-1 then a
// "Connected to {provider}" success step-2. Phase F2 (Node backend) will redirect back here
// with `?connection_status=success|error` on its OAuth callback; today's Python callback sends
// no such param, so its absence renders the pre-existing step-1 provider grid — no regression.
export const connectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/connections/connect',
  validateSearch: (search: Record<string, unknown>): { connection_status?: 'success' | 'error' } =>
    search.connection_status === 'success' || search.connection_status === 'error'
      ? { connection_status: search.connection_status }
      : {},
  component: ConnectPage,
})

type SyncResult = {
  accounts: number
  transactions: number
  error?: string
  pending?: boolean
}

type FileFormState = {
  displayName: string
  source: string
  authMode: AuthMode
  syncInterval: string
}

// Derive a display name from the JSON file referenced by a path or URL, used when the
// user leaves the display name blank. e.g. "/data/finances.json" -> "finances".
function deriveNameFromSource(source: string): string {
  const trimmed = source.trim()
  if (!trimmed) return ''
  // Drop query string / hash, then take the last path segment.
  const withoutQuery = trimmed.split(/[?#]/)[0]
  const segment = withoutQuery.split('/').filter(Boolean).pop() ?? ''
  return segment.replace(/\.json$/i, '')
}

const SYNC_INTERVAL_OPTIONS = [
  { value: '15m', label: 'Every 15 minutes' },
  { value: '1h', label: 'Every hour' },
  { value: '6h', label: 'Every 6 hours' },
  { value: '1d', label: 'Daily' },
  { value: 'manual', label: 'Manual only' },
]

const AUTH_MODE_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'api_key', label: 'API Key' },
  { value: 'bearer', label: 'Bearer token' },
  { value: 'basic', label: 'Basic auth' },
]

function OAuthReturnStep({ status }: { status: 'success' | 'error' }) {
  const navigate = useNavigate()
  const isSuccess = status === 'success'
  return (
    <Card className="mx-auto max-w-md">
      <CardContent className="flex flex-col items-center gap-4 py-10 text-center">
        {isSuccess ? (
          <CheckCircle2 className="h-12 w-12 text-primary" />
        ) : (
          <XCircle className="h-12 w-12 text-destructive" />
        )}
        <div>
          <h2 className="text-lg font-semibold text-foreground">
            {isSuccess ? 'Connected' : 'Connection failed'}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {isSuccess
              ? 'Your provider was connected successfully.'
              : 'We could not complete the connection. You can try again.'}
          </p>
        </div>
        <div className="flex gap-2">
          {isSuccess ? (
            <Button onClick={() => void navigate({ to: '/connections' })}>View connections</Button>
          ) : (
            <Button variant="outline" onClick={() => void navigate({ to: '/connections/connect' })}>
              Try again
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  )
}

function ConnectPage() {
  const navigate = useNavigate()
  const { connection_status } = useSearch({ from: connectRoute.id })
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // JSON file provider dialog state
  const [fileDialogProvider, setFileDialogProvider] = useState<ProviderTypeResponse | null>(null)
  const [fileForm, setFileForm] = useState<FileFormState>({
    displayName: '',
    source: '',
    authMode: 'none',
    syncInterval: '1h',
  })
  const [fileCredentials, setFileCredentials] = useState<CredentialState>(EMPTY_CREDENTIALS)
  const [syncResult, setSyncResult] = useState<SyncResult | null>(null)
  const [createdConnectionId, setCreatedConnectionId] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  // C-11 (plan §8 Phase D/Phase G task 2): the JSON provider now also accepts a direct file
  // upload, not just a server-side path/URL. `JsonImportDropzone` was built ahead of time and
  // gated off pending this wiring — see that file's own doc comment.
  const [sourceMode, setSourceMode] = useState<'url' | 'upload'>('url')
  const [uploadedFile, setUploadedFile] = useState<File | null>(null)

  const { data: providersResult, isLoading: providersLoading } = useListProviders()
  const providers = providersResult?.status === 200 ? providersResult.data : []

  const { mutateAsync: startOAuth } = useOAuthStart()
  const { mutateAsync: createConnection } = useCreateConnection()
  const { mutateAsync: syncConnection } = useSyncConnection()
  const { mutateAsync: importJson } = useImportConnectionJson()

  const handleConnect = async (provider: ProviderTypeResponse) => {
    if (provider.auth_kind === 'file') {
      // Open the JSON config dialog instead of redirecting
      setFileDialogProvider(provider)
      setFileForm({
        displayName: '',
        source: '',
        authMode: 'none',
        syncInterval: '1h',
      })
      setFileCredentials(EMPTY_CREDENTIALS)
      setSourceMode('url')
      setUploadedFile(null)
      setSyncResult(null)
      setCreatedConnectionId(null)
      setFormError(null)
      return
    }

    // OAuth flow: single call, no connection row beforehand
    setIsLoading(true)
    setError(null)
    try {
      const { auth_url } = await startOAuth({
        provider_type: provider.provider_type,
        display_name: provider.display_name,
      })
      window.location.href = auth_url
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to initiate connection')
      setIsLoading(false)
    }
  }

  const handleFileConnect = async () => {
    if (!fileDialogProvider) return
    if (sourceMode === 'upload' && !uploadedFile) {
      setFormError('Choose a JSON file to upload.')
      return
    }
    if (sourceMode === 'url' && !fileForm.source.trim()) {
      setFormError('File path or URL is required.')
      return
    }
    setIsLoading(true)
    setFormError(null)
    setSyncResult(null)

    try {
      const config: Record<string, unknown> = {
        auth_mode: fileForm.authMode === 'none' ? undefined : fileForm.authMode,
        sync_interval: fileForm.syncInterval,
      }
      if (sourceMode === 'url') {
        const isUrl = fileForm.source.startsWith('http://') || fileForm.source.startsWith('https://')
        if (isUrl) {
          config.url = fileForm.source
        } else {
          config.path = fileForm.source
        }
      }

      // Fall back to the JSON file name when the user left the display name blank,
      // then to the provider's default name.
      const displayName =
        fileForm.displayName.trim() ||
        (sourceMode === 'url' ? deriveNameFromSource(fileForm.source) : uploadedFile?.name) ||
        fileDialogProvider.display_name

      const credentials = buildCredentials(fileForm.authMode, fileCredentials)
      const connection = await createConnection({
        provider_type: fileDialogProvider.provider_type,
        display_name: displayName,
        config,
        ...(credentials ? { credentials } : {}),
      })
      setCreatedConnectionId(connection.id)

      // Trigger sync (or upload-import) then poll until terminal status or 30 s cap.
      try {
        if (sourceMode === 'upload' && uploadedFile) {
          await importJson({ connectionId: connection.id, file: uploadedFile })
        } else {
          await syncConnection(connection.id)
        }
        const PENDING = new Set(['queued', 'running'])
        const MAX_ATTEMPTS = 15
        const INTERVAL_MS = 2_000
        let latest = null
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
          if (attempt > 0) {
            await new Promise((r) => setTimeout(r, INTERVAL_MS))
          }
          const result = await listConnectionSyncRuns(connection.id)
          const runs = result.status === 200 ? result.data.items : []
          latest = runs[0] ?? null
          if (!latest || !PENDING.has(latest.status)) break
          // Still in flight — update UI with pending indicator so user sees activity.
          setSyncResult({
            accounts: 0,
            transactions: 0,
            error: undefined,
            pending: true,
          })
        }
        if (latest?.status === 'failed') {
          setSyncResult({
            accounts: 0,
            transactions: 0,
            error: latest.error_code
              ? `${latest.error_code}${latest.error_detail ? ': ' + JSON.stringify(latest.error_detail) : ''}`
              : 'Sync failed',
          })
        } else {
          setSyncResult({
            accounts: latest?.accounts_synced ?? 0,
            transactions: latest?.transactions_synced ?? 0,
          })
        }
      } catch {
        setSyncResult({
          accounts: 0,
          transactions: 0,
          error: 'Sync request failed',
        })
      }
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to create connection')
    } finally {
      setIsLoading(false)
    }
  }

  // OAuth step-2: the backend's callback redirect landed us back here with a status. Show the
  // success/error step instead of the provider grid — this is a distinct, terminal state.
  if (connection_status) {
    return (
      <AppShell>
        <div className="p-6">
          <OAuthReturnStep status={connection_status} />
        </div>
      </AppShell>
    )
  }

  return (
    <AppShell>
      <div className="space-y-6 p-6 max-w-7xl mx-auto">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Connect a provider
          </h1>
          <p className="mt-1 text-muted-foreground">Select a provider to connect to Manifold.</p>
        </div>

        {error && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
            {error}
          </div>
        )}

        {providersLoading ? (
          <div className="grid gap-4 lg:grid-cols-3">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-3">
            {providers.map((provider) => (
              <Card
                key={provider.provider_type}
                className="transition-all hover:ring-2 hover:ring-primary/40"
              >
                <CardHeader>
                  <CardTitle>{provider.display_name}</CardTitle>
                  <CardDescription>
                    {provider.auth_kind === 'file'
                      ? 'Import from a JSON file or URL on a schedule.'
                      : 'Connect via secure OAuth.'}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    {provider.provider_type}
                  </span>
                </CardContent>
                <CardFooter>
                  <Button
                    onClick={() => void handleConnect(provider)}
                    disabled={isLoading}
                    className="w-full"
                  >
                    Connect &rarr;
                  </Button>
                </CardFooter>
              </Card>
            ))}
            {providers.length === 0 && !providersLoading && (
              <p className="text-muted-foreground">No providers available.</p>
            )}
          </div>
        )}

        {isLoading && !fileDialogProvider && (
          <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-background/80 backdrop-blur-sm">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
            <p className="mt-4 font-medium text-foreground">Initiating connection...</p>
          </div>
        )}

        {/* JSON file provider config dialog */}
        <Dialog
          open={fileDialogProvider !== null}
          onOpenChange={(open) => {
            if (!open) setFileDialogProvider(null)
          }}
        >
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Configure JSON source</DialogTitle>
              <DialogDescription>
                Provide the file path or URL of your JSON data file and choose how often Manifold
                should read it.
              </DialogDescription>
            </DialogHeader>

            {syncResult ? (
              // Show load result after successful creation + sync
              <div className="space-y-4">
                {syncResult.pending ? (
                  <div className="rounded-lg border border-border bg-muted/30 p-3 text-sm text-foreground space-y-1">
                    <p className="font-medium text-muted-foreground">Syncing&hellip;</p>
                    <p className="text-muted-foreground">Waiting for sync to complete.</p>
                  </div>
                ) : syncResult.error ? (
                  <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                    Sync failed: {syncResult.error}
                  </div>
                ) : (
                  <div className="rounded-lg border border-border bg-muted/30 p-3 text-sm text-foreground space-y-1">
                    <p className="font-medium text-foreground">File loaded successfully.</p>
                    <p className="text-muted-foreground">
                      {syncResult.accounts} account
                      {syncResult.accounts !== 1 ? 's' : ''}, {syncResult.transactions} transaction
                      {syncResult.transactions !== 1 ? 's' : ''} imported.
                    </p>
                  </div>
                )}
                {!syncResult.pending && (
                  <DialogFooter>
                    {createdConnectionId && (
                      <Button
                        onClick={() => {
                          setFileDialogProvider(null)
                          void navigate({
                            to: '/connections/$connectionId',
                            params: { connectionId: createdConnectionId },
                          })
                        }}
                      >
                        View connection
                      </Button>
                    )}
                    <Button variant="outline" onClick={() => setFileDialogProvider(null)}>
                      Done
                    </Button>
                  </DialogFooter>
                )}
              </div>
            ) : (
              // Config form
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="file-display-name">Display name</Label>
                  <Input
                    id="file-display-name"
                    placeholder="Defaults to the JSON file name"
                    value={fileForm.displayName}
                    onChange={(e) =>
                      setFileForm((f) => ({
                        ...f,
                        displayName: e.target.value,
                      }))
                    }
                  />
                </div>

                <div className="space-y-1.5">
                  <Label>Source</Label>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={sourceMode === 'url' ? 'default' : 'outline'}
                      onClick={() => setSourceMode('url')}
                    >
                      Path / URL
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={sourceMode === 'upload' ? 'default' : 'outline'}
                      onClick={() => setSourceMode('upload')}
                    >
                      Upload file
                    </Button>
                  </div>
                </div>

                {sourceMode === 'url' ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="file-source">File path or URL</Label>
                    <Input
                      id="file-source"
                      placeholder="/data/finances.json or https://example.com/data.json"
                      value={fileForm.source}
                      onChange={(e) => setFileForm((f) => ({ ...f, source: e.target.value }))}
                    />
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <Label>JSON file</Label>
                    <JsonImportDropzone onFileSelected={setUploadedFile} disabled={isLoading} />
                    {uploadedFile && (
                      <p className="text-xs text-muted-foreground">Selected: {uploadedFile.name}</p>
                    )}
                  </div>
                )}

                {sourceMode === 'url' && (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="auth-mode">Auth mode</Label>
                      <Select
                        value={fileForm.authMode}
                        onValueChange={(v) => {
                          setFileForm((f) => ({ ...f, authMode: v as AuthMode }))
                          setFileCredentials(EMPTY_CREDENTIALS)
                        }}
                      >
                        <SelectTrigger id="auth-mode" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {AUTH_MODE_OPTIONS.map((o) => (
                            <SelectItem key={o.value} value={o.value}>
                              {o.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    <AuthCredentialFields
                      authMode={fileForm.authMode}
                      credentials={fileCredentials}
                      onChange={(patch) => setFileCredentials((c) => ({ ...c, ...patch }))}
                      idPrefix="connect"
                    />

                    <div className="space-y-1.5">
                      <Label htmlFor="sync-interval">Sync frequency</Label>
                      <Select
                        value={fileForm.syncInterval}
                        onValueChange={(v) => setFileForm((f) => ({ ...f, syncInterval: v }))}
                      >
                        <SelectTrigger id="sync-interval" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {SYNC_INTERVAL_OPTIONS.map((o) => (
                            <SelectItem key={o.value} value={o.value}>
                              {o.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </>
                )}

                {formError && <p className="text-sm text-destructive">{formError}</p>}

                <DialogFooter>
                  <Button
                    variant="outline"
                    type="button"
                    onClick={() => setFileDialogProvider(null)}
                    disabled={isLoading}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    onClick={() => void handleFileConnect()}
                    disabled={isLoading}
                  >
                    {isLoading ? 'Connecting…' : 'Connect & load'}
                  </Button>
                </DialogFooter>
              </div>
            )}
          </DialogContent>
        </Dialog>
      </div>
    </AppShell>
  )
}
