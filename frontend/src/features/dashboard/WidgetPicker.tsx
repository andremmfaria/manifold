import { Check, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { WIDGET_LABELS, WIDGET_TYPES, type WidgetType } from './useDashboardWidgets'

/** Per-slot "Change" control (plan §8 Phase 4): offers all 5 widget types. */
export function WidgetPicker({
  value,
  onChange,
}: {
  value: WidgetType
  onChange: (next: WidgetType) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-1 text-xs text-muted-foreground">
          Change
          <ChevronDown className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {WIDGET_TYPES.map((type) => (
          <DropdownMenuItem key={type} onSelect={() => onChange(type)}>
            {type === value && <Check className="h-4 w-4" />}
            <span className={type === value ? '' : 'pl-6'}>{WIDGET_LABELS[type]}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
