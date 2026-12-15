// How numbers and times are written on the page.

const MINUS = '−'; // a real minus sign: the same width as "+", so columns line up

// American odds as a decimal multiplier: +150 -> 2.5, -200 -> 1.5. Used to compare prices.
export const toDecimal = (american) => (american > 0 ? 1 + american / 100 : 1 + 100 / -american);

// A price as the visitor reads it. `american` is what the feed sends (an integer such as -110).
// Decimal prices below 1.10 get a third place: -5000 is 1.020 and -4500 is 1.022.
export function price(american, format) {
  if (format === 'decimal') return toDecimal(american).toFixed(toDecimal(american) < 1.1 ? 3 : 2);
  return american > 0 ? `+${american}` : `${MINUS}${Math.abs(american)}`;
}

// A spread: +1.5, −1.5, or PK when neither side gives points.
export function spread(point) {
  if (point === 0) return 'PK';
  return point > 0 ? `+${point}` : `${MINUS}${Math.abs(point)}`;
}

// Dates and times in the site's time zone.
export function makeClock(timeZone) {
  const fmt = (options) => new Intl.DateTimeFormat('en-US', { timeZone, ...options });
  const day = fmt({ weekday: 'long', month: 'long', day: 'numeric' });
  const shortDay = fmt({ weekday: 'short', month: 'short', day: 'numeric' });
  const time = fmt({ hour: 'numeric', minute: '2-digit' });
  const seconds = fmt({ hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const zone = fmt({ timeZoneName: 'short' });
  const zoneName = fmt({ timeZoneName: 'shortGeneric' });
  const name = (ms) => zoneName.formatToParts(ms).find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
  const shortName = (ms) => zone.formatToParts(ms).find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
  // For a whole board: a zone that keeps one name all year (UTC, Arizona's MST) by that name;
  // one that changes its clocks by its year-round name ("ET", not "EST" or "EDT"), so a board
  // with games on both sides of a clock change is right for all of them.
  const yearRound = shortName(Date.UTC(2026, 0, 15)) === shortName(Date.UTC(2026, 6, 15));
  const key = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  return {
    day: (ms) => day.format(ms), // Tuesday, December 15
    shortDay: (ms) => shortDay.format(ms), // Tue, Dec 15
    time: (ms) => time.format(ms), // 7:10 PM
    seconds: (ms) => seconds.format(ms), // 7:10:42 PM
    zone: shortName, // EST
    zoneName: () => (yearRound ? shortName(Date.UTC(2026, 0, 15)) : name(Date.UTC(2026, 0, 15))), // ET
    dayKey: (ms) => key.format(ms), // 2026-12-15, to group games by day
  };
}

// "4 min" or "2 h": how long ago, in words, for the notice that prices stopped updating.
export function ago(ms) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 90) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
}
