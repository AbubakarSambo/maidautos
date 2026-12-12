import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateTripDto } from './dto/create-trip.dto';
import { CreateBulkTripsDto } from './dto/create-bulk-trips.dto';
import { AddStatusUpdateDto } from './dto/add-status-update.dto';
import { Prisma, TripStatus } from '@prisma/client';

// Must match PENDING_PAYMENT_HOLD_MINUTES in bookings.service.ts — a booking
// still awaiting online payment only holds its seat for this long.
const PENDING_PAYMENT_HOLD_MINUTES = 15;

// Nigeria (WAT) is a fixed UTC+1 with no DST. Admin-entered datetime-local strings
// (e.g. "2026-08-29T07:00") carry no timezone info, so parsing them with plain
// `new Date(...)` depends on whatever timezone the server process happens to run in —
// on a UTC server that silently shifts every departure time by an hour once displayed
// back in Nigeria. Anchoring explicitly to +01:00 keeps the stored instant correct
// regardless of the server's own timezone.
function parseWatDateTime(localDateTime: string): Date {
  if (/[Zz]|[+-]\d{2}:?\d{2}$/.test(localDateTime)) return new Date(localDateTime);
  const withSeconds = localDateTime.length === 16 ? `${localDateTime}:00` : localDateTime;
  return new Date(`${withSeconds}+01:00`);
}

@Injectable()
export class TripsService {
  constructor(private prisma: PrismaService) {}

  async findAll(filters?: { status?: TripStatus; date?: string; dateFrom?: string; dateTo?: string }) {
    const where: any = {};
    if (filters?.status) where.status = filters.status;
    if (filters?.dateFrom || filters?.dateTo) {
      const range: any = {};
      if (filters.dateFrom) range.gte = new Date(filters.dateFrom);
      if (filters.dateTo) {
        const to = new Date(filters.dateTo);
        to.setDate(to.getDate() + 1);
        range.lt = to;
      }
      where.departureDateTime = range;
    } else if (filters?.date) {
      const d = new Date(filters.date);
      const next = new Date(d);
      next.setDate(next.getDate() + 1);
      where.departureDateTime = { gte: d, lt: next };
    }

    const holdCutoff = new Date(Date.now() - PENDING_PAYMENT_HOLD_MINUTES * 60 * 1000);

    return this.prisma.trip.findMany({
      where,
      include: {
        route: {
          include: {
            originStop: true,
            destinationStop: true,
            routeStops: { include: { stop: true }, orderBy: { order: 'asc' } },
            segmentFares: true,
          },
        },
        car: true,
        driver: true,
        statusUpdates: { orderBy: { createdAt: 'desc' }, take: 1 },
        _count: {
          select: {
            bookings: {
              where: {
                status: { in: ['CONFIRMED', 'COMPLETED'] },
                OR: [{ paymentStatus: { not: 'PENDING' } }, { createdAt: { gte: holdCutoff } }],
              },
            },
          },
        },
      },
      orderBy: { departureDateTime: 'desc' },
    });
  }

  async search(originStopId: string, destinationStopId: string, date: string) {
    // Find routes that contain both stops in the correct order
    const routes = await this.prisma.route.findMany({
      where: { isActive: true },
      include: {
        routeStops: { orderBy: { order: 'asc' } },
        originStop: true,
        destinationStop: true,
      },
    });

    // Filter routes where origin stop order < destination stop order
    const validRouteIds = routes
      .filter((route) => {
        const pickup = route.routeStops.find((rs) => rs.stopId === originStopId);
        const dropoff = route.routeStops.find((rs) => rs.stopId === destinationStopId);
        return pickup && dropoff && pickup.order < dropoff.order;
      })
      .map((r) => r.id);

    if (validRouteIds.length === 0) return { trips: [], isFallback: false, fallbackDate: null };

    const searchInclude = {
      route: {
        include: {
          originStop: true,
          destinationStop: true,
          routeStops: { include: { stop: true }, orderBy: { order: 'asc' } },
          segmentFares: true,
        },
      },
      car: true,
      driver: { select: { id: true, firstName: true, lastName: true } },
      statusUpdates: { orderBy: { createdAt: 'desc' }, take: 1 },
      bookings: {
        where: { status: { in: ['CONFIRMED', 'COMPLETED'] } },
        select: { seatNumber: true, pickupStopId: true, dropoffStopId: true },
      },
    } satisfies Prisma.TripInclude;

    const d = new Date(date);
    const next = new Date(d);
    next.setDate(next.getDate() + 1);
    // Trip status only changes when an admin updates it, so a trip that left this
    // morning can still be SCHEDULED tonight. Never offer one whose departure time
    // has passed — otherwise riders pay for a car that's already gone.
    const now = new Date();
    const notDeparted = (from: Date) => (from > now ? from : now);

    const trips = await this.prisma.trip.findMany({
      where: {
        routeId: { in: validRouteIds },
        departureDateTime: { gte: notDeparted(d), lt: next },
        status: { in: ['SCHEDULED', 'BOARDING'] },
        bookingsClosed: false,
      },
      include: searchInclude,
      orderBy: { departureDateTime: 'asc' },
    });

    if (trips.length > 0) return { trips, isFallback: false, fallbackDate: null };

    // No trips on the searched date — find the next day (anywhere in the future)
    // that has an available trip on this route, and surface that instead of an
    // empty result, so a rider searching Oct 9 sees the Oct 10 trip rather than nothing.
    const nextAvailable = await this.prisma.trip.findFirst({
      where: {
        routeId: { in: validRouteIds },
        departureDateTime: { gte: notDeparted(next) },
        status: { in: ['SCHEDULED', 'BOARDING'] },
        bookingsClosed: false,
      },
      orderBy: { departureDateTime: 'asc' },
    });

    if (!nextAvailable) return { trips: [], isFallback: false, fallbackDate: null };

    const fallbackDayStart = new Date(Date.UTC(
      nextAvailable.departureDateTime.getUTCFullYear(),
      nextAvailable.departureDateTime.getUTCMonth(),
      nextAvailable.departureDateTime.getUTCDate(),
    ));
    const fallbackDayEnd = new Date(fallbackDayStart);
    fallbackDayEnd.setDate(fallbackDayEnd.getDate() + 1);

    const fallbackTrips = await this.prisma.trip.findMany({
      where: {
        routeId: { in: validRouteIds },
        departureDateTime: { gte: notDeparted(fallbackDayStart), lt: fallbackDayEnd },
        status: { in: ['SCHEDULED', 'BOARDING'] },
        bookingsClosed: false,
      },
      include: searchInclude,
      orderBy: { departureDateTime: 'asc' },
    });

    return {
      trips: fallbackTrips,
      isFallback: true,
      fallbackDate: fallbackDayStart.toISOString().split('T')[0],
    };
  }

  async findOne(id: string) {
    const holdCutoff = new Date(Date.now() - PENDING_PAYMENT_HOLD_MINUTES * 60 * 1000);

    const trip = await this.prisma.trip.findUnique({
      where: { id },
      relationLoadStrategy: 'join',
      include: {
        route: {
          include: {
            originStop: true,
            destinationStop: true,
            routeStops: { include: { stop: true }, orderBy: { order: 'asc' } },
            segmentFares: true,
          },
        },
        car: true,
        driver: true,
        statusUpdates: { include: { stop: true, createdBy: { select: { id: true, firstName: true, lastName: true } } }, orderBy: { createdAt: 'desc' } },
        bookings: {
          where: {
            status: { in: ['CONFIRMED', 'COMPLETED'] },
            OR: [{ paymentStatus: { not: 'PENDING' } }, { createdAt: { gte: holdCutoff } }],
          },
          select: { seatNumber: true, pickupStopId: true, dropoffStopId: true, status: true, paymentStatus: true, createdAt: true },
        },
      },
    });
    if (!trip) throw new NotFoundException('Trip not found');
    return trip;
  }

  // Returns which seats are available for a given segment (pickup → dropoff)
  async getAvailableSeats(tripId: string, pickupStopId: string, dropoffStopId: string) {
    const trip = await this.findOne(tripId);

    const pickupStop = trip.route.routeStops.find((rs) => rs.id === pickupStopId);
    const dropoffStop = trip.route.routeStops.find((rs) => rs.id === dropoffStopId);

    if (!pickupStop || !dropoffStop) throw new BadRequestException('Invalid stop IDs for this trip');
    if (pickupStop.order >= dropoffStop.order) throw new BadRequestException('Pickup must come before dropoff');

    // A seat is TAKEN for the requested segment if any confirmed booking overlaps it
    // Overlap: booking.pickup.order < requested.dropoff.order AND booking.dropoff.order > requested.pickup.order
    const routeStopOrderMap = new Map(trip.route.routeStops.map((rs) => [rs.id, rs.order]));

    const holdCutoff = new Date(Date.now() - PENDING_PAYMENT_HOLD_MINUTES * 60 * 1000);
    const takenSeats = new Set<number>();
    for (const booking of trip.bookings) {
      // An expired payment hold (still PENDING past the hold window) no longer blocks the seat.
      if (booking.paymentStatus === 'PENDING' && booking.createdAt < holdCutoff) continue;
      const bPickupOrder = routeStopOrderMap.get(booking.pickupStopId) ?? -1;
      const bDropoffOrder = routeStopOrderMap.get(booking.dropoffStopId) ?? -1;
      const overlaps = bPickupOrder < dropoffStop.order && bDropoffOrder > pickupStop.order;
      if (overlaps) takenSeats.add(booking.seatNumber);
    }

    const allSeats = Array.from({ length: trip.car.capacity }, (_, i) => i + 1);
    return {
      total: trip.car.capacity,
      available: allSeats.filter((s) => !takenSeats.has(s)),
      taken: Array.from(takenSeats),
    };
  }

  async create(dto: CreateTripDto) {
    return this.prisma.trip.create({
      data: {
        routeId: dto.routeId,
        carId: dto.carId,
        driverId: dto.driverId,
        departureDateTime: parseWatDateTime(dto.departureDateTime),
        priceOverride: dto.priceOverride,
        notes: dto.notes,
      },
      include: {
        route: { include: { originStop: true, destinationStop: true, routeStops: { include: { stop: true }, orderBy: { order: 'asc' } }, segmentFares: true } },
        car: true,
        driver: true,
      },
    });
  }

  async createBulk(dto: CreateBulkTripsDto) {
    const [sy, sm, sd] = dto.startDate.split('-').map(Number);
    const [ey, em, ed] = dto.endDate.split('-').map(Number);
    const cursor = new Date(Date.UTC(sy, sm - 1, sd));
    const endUTC = new Date(Date.UTC(ey, em - 1, ed));
    if (endUTC < cursor) throw new BadRequestException('endDate must be on or after startDate');

    const daysSet = new Set(dto.daysOfWeek);
    const tripsToCreate: {
      routeId: string;
      carId: string;
      driverId: string;
      departureDateTime: Date;
      priceOverride?: number;
      notes?: string;
    }[] = [];

    while (cursor <= endUTC) {
      if (daysSet.has(cursor.getUTCDay())) {
        const dateStr = cursor.toISOString().slice(0, 10);
        tripsToCreate.push({
          routeId: dto.routeId,
          carId: dto.carId,
          driverId: dto.driverId,
          departureDateTime: parseWatDateTime(`${dateStr}T${dto.departureTime}`),
          priceOverride: dto.priceOverride,
          notes: dto.notes,
        });
      }
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }

    if (tripsToCreate.length === 0) {
      throw new BadRequestException('No dates in this range match the selected days of week');
    }

    await this.prisma.trip.createMany({ data: tripsToCreate });
    return { count: tripsToCreate.length };
  }

  async update(id: string, dto: Partial<CreateTripDto>) {
    const trip = await this.findOne(id);
    const data: any = { ...dto };
    if (dto.departureDateTime) data.departureDateTime = parseWatDateTime(dto.departureDateTime);
    if (!dto.routeId || dto.routeId === trip.routeId) {
      return this.prisma.trip.update({ where: { id }, data });
    }

    if (trip.status !== 'SCHEDULED' && trip.status !== 'BOARDING') {
      throw new BadRequestException('The route can only be changed before the trip departs');
    }
    return this.prisma.$transaction(async (tx) => {
      await this.moveBookingsToRoute(tx, id, dto.routeId);
      return tx.trip.update({ where: { id }, data });
    });
  }

  // Bookings point at the route's own stop rows, so changing a trip's route means
  // re-pointing each one at the same stop on the new route. Seats, ticket codes and
  // amounts are left alone. Refuses if anyone holding a seat can't be carried over.
  private async moveBookingsToRoute(tx: Prisma.TransactionClient, tripId: string, routeId: string) {
    const route = await tx.route.findUnique({ where: { id: routeId }, include: { routeStops: true } });
    if (!route || !route.isActive) throw new BadRequestException('Choose an active route');

    const holdCutoff = new Date(Date.now() - PENDING_PAYMENT_HOLD_MINUTES * 60 * 1000);
    const bookings = await tx.booking.findMany({
      where: { tripId },
      include: { pickupStop: true, dropoffStop: true },
    });
    const newStops = new Map(route.routeStops.map((rs) => [rs.stopId, rs]));
    const seated: { seatNumber: number; from: number; to: number }[] = [];

    for (const booking of bookings) {
      const pickup = newStops.get(booking.pickupStop.stopId);
      const dropoff = newStops.get(booking.dropoffStop.stopId);
      const fits = !!pickup && !!dropoff && pickup.order < dropoff.order;
      const expiredHold = booking.paymentStatus === 'PENDING' && booking.createdAt < holdCutoff;
      const holdsSeat = (booking.status === 'CONFIRMED' || booking.status === 'COMPLETED') && !expiredHold;

      if (holdsSeat) {
        if (!fits) {
          throw new BadRequestException(
            `Ticket ${booking.ticketCode} (seat ${booking.seatNumber}) has a pickup or dropoff that the new route doesn't cover`,
          );
        }
        if (seated.some((s) => s.seatNumber === booking.seatNumber && s.from < dropoff.order && s.to > pickup.order)) {
          throw new BadRequestException(`Seat ${booking.seatNumber} would be double-booked on the new route`);
        }
        seated.push({ seatNumber: booking.seatNumber, from: pickup.order, to: dropoff.order });
      }

      // Cancelled or changed tickets move too where they can — a late payment can revive one.
      if (fits) {
        await tx.booking.update({
          where: { id: booking.id },
          data: { pickupStopId: pickup.id, dropoffStopId: dropoff.id },
        });
      }
    }
  }

  async updateStatus(id: string, status: TripStatus) {
    await this.findOne(id);
    return this.prisma.trip.update({ where: { id }, data: { status } });
  }

  async setBookingsClosed(id: string, closed: boolean) {
    await this.findOne(id);
    return this.prisma.trip.update({ where: { id }, data: { bookingsClosed: closed } });
  }

  async addStatusUpdate(tripId: string, dto: AddStatusUpdateDto, adminId: string) {
    await this.findOne(tripId);
    return this.prisma.tripStatusUpdate.create({
      data: {
        tripId,
        checkpointLabel: dto.checkpointLabel,
        stopId: dto.stopId,
        note: dto.note,
        createdById: adminId,
      },
      include: { stop: true, createdBy: { select: { id: true, firstName: true, lastName: true } } },
    });
  }
}
