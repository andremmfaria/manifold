import { useCallback, useState } from 'react'
import { UploadCloud } from 'lucide-react'
import { cn } from '@/lib/utils'

// C-11 (plan §8 Phase D / Phase G task 2): the JSON provider's drag-and-drop file import.
// Wired up in `routes/connections/connect.tsx` (JSON provider dialog's "Upload file" mode),
// backed by the real `POST /connections/{id}/json-import` multipart endpoint now that
// backend-node implements it (see generated/connections/connections.ts::importConnectionJson).
export const JSON_IMPORT_DROPZONE_ENABLED = true

export function JsonImportDropzone({
  onFileSelected,
  disabled,
}: {
  onFileSelected: (file: File) => void
  disabled?: boolean
}) {
  const [isDragOver, setIsDragOver] = useState(false)

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault()
      setIsDragOver(false)
      if (disabled) return
      const file = e.dataTransfer.files?.[0]
      if (file) onFileSelected(file)
    },
    [disabled, onFileSelected],
  )

  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      onDragOver={(e) => {
        e.preventDefault()
        if (!disabled) setIsDragOver(true)
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-8 text-center transition-colors',
        disabled
          ? 'cursor-not-allowed border-border/50 text-muted-foreground/50'
          : 'cursor-pointer border-border text-muted-foreground hover:border-primary/40 hover:text-foreground',
        isDragOver && !disabled && 'border-primary/60 bg-primary/5 text-foreground',
      )}
    >
      <UploadCloud className="h-8 w-8" />
      <p className="text-sm font-medium">Drop a JSON file here</p>
      <p className="text-xs">or click to browse</p>
      <input
        type="file"
        accept=".json,application/json"
        disabled={disabled}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) onFileSelected(file)
        }}
      />
    </div>
  )
}
