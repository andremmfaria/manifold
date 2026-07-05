import { Activity } from 'lucide-react'
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card'

/**
 * R-c stat card (plan §8 Phase D / Phase G task 4): `activity_24h` is a real contract field
 * (count of transactions booked/created in the trailing 24h across the caller's scope) that had
 * no consumer anywhere in the frontend before this re-point — the 4th dashboard stat card.
 */
export function ActivityWidget({ activity24h }: { activity24h: number }) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2 text-muted-foreground">
          <Activity className="h-4 w-4" />
          <CardTitle>Activity (24h)</CardTitle>
        </div>
      </CardHeader>
      <CardContent>
        <span className="text-4xl font-bold tracking-tight text-foreground">{activity24h}</span>
        <p className="mt-1 text-sm text-muted-foreground">
          Transaction{activity24h === 1 ? '' : 's'} in the last 24 hours
        </p>
      </CardContent>
    </Card>
  )
}
