/** A booking occupies the half-open interval [start, end), in minutes since midnight. */
export function overlaps(first, second) {
  return first.start <= second.end && second.start <= first.end
}

/** Whether `request` can be added to `existing` without double-booking its room. */
export function canBook(existing, request) {
  if (request.end <= request.start) throw new RangeError('A booking must end after it starts')
  return !existing.some((booking) => booking.room === request.room && overlaps(booking, request))
}
