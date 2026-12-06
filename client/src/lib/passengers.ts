// Mirrors the API's child fare rule (bookings.service.ts).
export const CHILD_FARE_RATE = 0.7
export const CHILD_AGE_LABEL = '2–12 years'
export const MAX_PASSENGERS_PER_BOOKING = 10

export type PassengerCounts = { adults: number; children: number }

// Base fare for one passenger; premium-seat surcharges are added on top, undiscounted.
export function fareForPassenger(baseFare: number, isChild?: boolean): number {
  return isChild ? Math.round(baseFare * CHILD_FARE_RATE * 100) / 100 : baseFare
}

// e.g. "2 Adults, 1 Child"
export function describePassengers({ adults, children }: PassengerCounts): string {
  const parts = [`${adults} Adult${adults === 1 ? '' : 's'}`]
  if (children > 0) parts.push(`${children} ${children === 1 ? 'Child' : 'Children'}`)
  return parts.join(', ')
}

export function countPassengers(passengers: { isChild?: boolean }[]): PassengerCounts {
  const children = passengers.filter((p) => p.isChild).length
  return { adults: passengers.length - children, children }
}

// Reads ?adults=&children= from a URL, clamped to what a booking allows.
export function parsePassengerCounts(params: URLSearchParams): PassengerCounts {
  const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.floor(n) || min))
  const adults = clamp(Number(params.get('adults')), 1, MAX_PASSENGERS_PER_BOOKING)
  const children = clamp(Number(params.get('children')), 0, MAX_PASSENGERS_PER_BOOKING - adults)
  return { adults, children }
}
