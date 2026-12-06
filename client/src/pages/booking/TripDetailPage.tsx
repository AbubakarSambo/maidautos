import { useState } from 'react'
import { useParams, useSearchParams, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Bus, MapPin, ArrowRight, Wifi, UtensilsCrossed } from 'lucide-react'
import { tripsApi } from '@/api'
import type { Trip } from '@/types'
import { SeatGrid } from '@/components/ui/SeatGrid'
import { BookingSteps, PassengerPicker } from '@/components/shared'
import { describePassengers, fareForPassenger, parsePassengerCounts, type PassengerCounts } from '@/lib/passengers'
import { formatDateTime, formatDuration, formatCurrency, getSegmentFare, getSegmentDuration } from '@/lib/utils'
import { posthog } from '@/lib/posthog'

export function TripDetailPage() {
  const { id } = useParams<{ id: string }>()
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const fromStopId = searchParams.get('from') || ''
  const toStopId = searchParams.get('to') || ''

  const counts = parsePassengerCounts(searchParams)
  const passengerCount = counts.adults + counts.children

  const [selectedSeats, setSelectedSeats] = useState<number[]>([])

  const toggleSeat = (seat: number) => {
    setSelectedSeats((prev) => {
      if (prev.includes(seat)) return prev.filter((s) => s !== seat)
      // With one passenger, tapping another seat moves them there.
      if (passengerCount === 1) return [seat]
      if (prev.length >= passengerCount) return prev
      return [...prev, seat]
    })
  }

  // Counts live in the URL so they survive going back from checkout.
  const setCounts = (next: PassengerCounts) => {
    setSearchParams(
      (params) => {
        params.set('adults', String(next.adults))
        params.set('children', String(next.children))
        return params
      },
      { replace: true },
    )
    setSelectedSeats((prev) => prev.slice(0, next.adults + next.children))
  }

  const { data: trip, isLoading } = useQuery<Trip>({
    queryKey: ['trip', id],
    queryFn: () => tripsApi.findOne(id!),
    enabled: !!id,
  })

  const pickupStop = trip?.route.routeStops.find((rs) => rs.stopId === fromStopId)
  const dropoffStop = trip?.route.routeStops.find((rs) => rs.stopId === toStopId)

  const { data: seatData } = useQuery({
    queryKey: ['available-seats', id, pickupStop?.id, dropoffStop?.id],
    queryFn: () => tripsApi.getAvailableSeats(id!, pickupStop!.id, dropoffStop!.id),
    enabled: !!id && !!pickupStop && !!dropoffStop,
  })

  if (isLoading) return <div className="min-h-screen bg-gray-50 flex items-center justify-center text-gray-500">Loading trip...</div>
  if (!trip) return <div className="min-h-screen bg-gray-50 flex items-center justify-center text-gray-500">Trip not found</div>

  const price = pickupStop && dropoffStop ? getSegmentFare(trip, pickupStop, dropoffStop) : 0
  const duration = pickupStop && dropoffStop ? getSegmentDuration(trip, pickupStop, dropoffStop) : trip.route.estimatedDurationMinutes
  const premiumSeatNumbers = trip.car.premiumSeatNumbers
  const premiumSeatSurcharge = Number(trip.car.premiumSeatSurcharge)
  const seatPrice = (seat: number) => price + (premiumSeatNumbers.includes(seat) ? premiumSeatSurcharge : 0)
  // Seats are filled adults first, in the order picked. Who sits where can be changed at checkout.
  const totalPrice = selectedSeats.reduce(
    (sum, seat, i) => sum + seatPrice(seat) - price + fareForPassenger(price, i >= counts.adults),
    0,
  )
  const seatsRemaining = passengerCount - selectedSeats.length

  const handleContinue = () => {
    if (seatsRemaining !== 0) return
    posthog.capture('checkout_started', {
      trip_id: trip.id,
      seat_count: selectedSeats.length,
      seats: selectedSeats,
      amount: totalPrice,
    })
    navigate(`/booking/checkout?tripId=${trip.id}&seats=${selectedSeats.join(',')}&pickup=${pickupStop?.id}&dropoff=${dropoffStop?.id}&amount=${totalPrice}&base=${price}&prices=${selectedSeats.map(seatPrice).join(',')}&children=${counts.children}`)
  }

  return (
    <div className="min-h-screen bg-gray-50">
      {/* Header */}
      <div className="bg-primary-dark px-4 py-4 flex items-center gap-3">
        <button onClick={() => navigate(-1)} className="p-1.5 hover:bg-white/10 rounded-lg text-white transition-colors">
          <ArrowLeft className="w-5 h-5" />
        </button>
        <span className="font-bold text-white">Select Your Seat</span>
      </div>

      <BookingSteps current={0} />

      <div className="max-w-lg mx-auto p-4 space-y-4">
        {/* Trip summary */}
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5">
          <div className="flex items-center gap-2 mb-4">
            <MapPin className="w-4 h-4 text-primary" />
            <span className="font-bold text-gray-900">{pickupStop?.stop.name || trip.route.originStop.name}</span>
            <ArrowRight className="w-4 h-4 text-gray-400" />
            <span className="font-bold text-gray-900">{dropoffStop?.stop.name || trip.route.destinationStop.name}</span>
          </div>
          <div className="grid grid-cols-3 gap-3 text-sm">
            <div><p className="text-[10px] font-bold text-gray-400 uppercase tracking-wide">Departure</p><p className="font-semibold text-gray-900 mt-0.5">{formatDateTime(trip.departureDateTime)}</p></div>
            <div><p className="text-[10px] font-bold text-gray-400 uppercase tracking-wide">Duration</p><p className="font-semibold text-gray-900 mt-0.5">{formatDuration(duration)}</p></div>
            <div><p className="text-[10px] font-bold text-gray-400 uppercase tracking-wide">Price</p><p className="font-semibold text-primary mt-0.5">{formatCurrency(price)}</p></div>
          </div>
          <div className="mt-4 pt-4 border-t border-gray-100 flex items-center gap-2 text-sm text-gray-500">
            <Bus className="w-4 h-4" />
            <span>{trip.car.make} {trip.car.model} · {trip.car.hasAC ? 'AC' : 'No AC'} · {trip.car.type}</span>
          </div>
          {(trip.car.hasWifi || trip.car.hasMeals) && (
            <div className="mt-2.5 flex items-center gap-3 text-xs text-primary/80 font-medium">
              {trip.car.hasWifi && <span className="flex items-center gap-1"><Wifi className="w-3.5 h-3.5" /> Free Wi-Fi</span>}
              {trip.car.hasMeals && <span className="flex items-center gap-1"><UtensilsCrossed className="w-3.5 h-3.5" /> Free Meals</span>}
            </div>
          )}
        </div>

        {/* Passengers */}
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-5">
          <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wide mb-2">Passengers</p>
          <PassengerPicker value={counts} onChange={setCounts} className="w-full font-semibold text-gray-900 text-sm" />
        </div>

        {/* Seat map */}
        <div className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-bold text-gray-900">Choose your seats</h3>
            <span className="text-xs text-gray-400">{selectedSeats.length} of {passengerCount} selected</span>
          </div>
          <SeatGrid
            carType={trip.car.type}
            capacity={trip.car.capacity}
            takenSeats={seatData?.taken || []}
            selectedSeats={selectedSeats}
            onToggleSeat={toggleSeat}
            premiumSeatNumbers={premiumSeatNumbers}
            premiumSeatSurcharge={premiumSeatSurcharge}
          />
        </div>

        {/* CTA */}
        <button
          disabled={seatsRemaining !== 0 || trip.bookingsClosed}
          onClick={handleContinue}
          className="w-full bg-primary hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed text-white py-4 rounded-xl font-bold text-lg transition-colors shadow-lg"
        >
          {trip.bookingsClosed
            ? 'Bookings closed for this trip'
            : seatsRemaining === 0
            ? `Continue — ${describePassengers(counts)} · ${formatCurrency(totalPrice)}`
            : `Select ${seatsRemaining} ${selectedSeats.length > 0 ? 'more ' : ''}seat${seatsRemaining > 1 ? 's' : ''} to continue`}
        </button>
      </div>
    </div>
  )
}
