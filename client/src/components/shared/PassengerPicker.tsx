import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Minus, Plus } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  CHILD_AGE_LABEL, CHILD_FARE_RATE, MAX_PASSENGERS_PER_BOOKING, describePassengers, type PassengerCounts,
} from '@/lib/passengers'

// Airline-style "1 Adult, 1 Child" selector. At least one adult is always required.
export function PassengerPicker({
  value,
  onChange,
  className,
}: {
  value: PassengerCounts
  onChange: (value: PassengerCounts) => void
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const full = value.adults + value.children >= MAX_PASSENGERS_PER_BOOKING

  useEffect(() => {
    if (!open) return
    const onClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div ref={rootRef} className="relative w-full">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn('flex items-center justify-between gap-2 text-left', className)}
      >
        <span className="truncate">{describePassengers(value)}</span>
        <ChevronDown className={cn('w-4 h-4 shrink-0 text-gray-muted transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="absolute z-50 mt-2 right-0 w-64 rounded-xl border border-outline-variant bg-surface shadow-lg p-4 space-y-4 text-left">
          <Stepper
            label="Adults"
            hint="13 years and above"
            count={value.adults}
            min={1}
            disableAdd={full}
            onChange={(adults) => onChange({ ...value, adults })}
          />
          <Stepper
            label="Children"
            hint={`${CHILD_AGE_LABEL} · ${Math.round(CHILD_FARE_RATE * 100)}% of fare`}
            count={value.children}
            min={0}
            disableAdd={full}
            onChange={(children) => onChange({ ...value, children })}
          />
          <button type="button" onClick={() => setOpen(false)} className="w-full bg-primary text-on-primary py-2 rounded-lg text-sm font-bold">
            Done
          </button>
        </div>
      )}
    </div>
  )
}

function Stepper({
  label, hint, count, min, disableAdd, onChange,
}: {
  label: string
  hint: string
  count: number
  min: number
  disableAdd: boolean
  onChange: (count: number) => void
}) {
  const buttonClass = 'w-8 h-8 rounded-full border border-outline-variant flex items-center justify-center text-primary disabled:opacity-30 disabled:cursor-not-allowed'
  return (
    <div className="flex items-center justify-between gap-3">
      <div>
        <p className="text-sm font-bold text-on-surface">{label}</p>
        <p className="text-xs text-on-surface-variant">{hint}</p>
      </div>
      <div className="flex items-center gap-3">
        <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={count <= min} onClick={() => onChange(count - 1)} className={buttonClass}>
          <Minus className="w-3.5 h-3.5" />
        </button>
        <span className="w-4 text-center text-sm font-bold text-on-surface">{count}</span>
        <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={disableAdd} onClick={() => onChange(count + 1)} className={buttonClass}>
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  )
}
