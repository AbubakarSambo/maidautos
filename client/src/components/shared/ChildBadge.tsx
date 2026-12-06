import { cn } from '@/lib/utils'

// Marks a child ticket wherever a booking is shown.
export function ChildBadge({ className }: { className?: string }) {
  return (
    <span className={cn('inline-block rounded-full bg-sky-100 text-sky-700 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide', className)}>
      Child
    </span>
  )
}
