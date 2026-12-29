// Kıble : direction de La Mecque, position du soleil (algorithme NOAA) et « heure de la Kıble ».
// L'heure de la Kıble est le moment où le soleil est exactement dans la direction de La Mecque :
// en se tournant face au soleil, on est face à la Kıble. Selon la saison et le lieu, il n'y en a pas
// (en hiver en France, le soleil se lève trop au sud) ; on cherche alors la prochaine date.
// Un second repère existe parfois : soleil exactement dans le dos (direction opposée).
const RAD = Math.PI / 180;
export const KAABA = { lat: 21.4225, lon: 39.8262 };

/** Cap vers La Mecque (degrés depuis le nord, sens horaire). */
export function qiblaBearing(lat, lon) {
  const p1 = lat * RAD, p2 = KAABA.lat * RAD, dl = (KAABA.lon - lon) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) / RAD) + 360) % 360;
}

/** Distance jusqu'à La Mecque en km (grand cercle). */
export function distanceKm(lat, lon) {
  const p1 = lat * RAD, p2 = KAABA.lat * RAD, dp = p2 - p1, dl = (KAABA.lon - lon) * RAD;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 6371.0088 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Azimut (depuis le nord, sens horaire) et hauteur du soleil, en degrés, à l'instant `ms` (epoch). */
export function sunPosition(ms, lat, lon) {
  const jd = ms / 86400000 + 2440587.5;
  const T = (jd - 2451545) / 36525;
  const L0 = ((280.46646 + T * (36000.76983 + T * 0.0003032)) % 360 + 360) % 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = Math.sin(M * RAD) * (1.914602 - T * (0.004817 + 0.000014 * T))
    + Math.sin(2 * M * RAD) * (0.019993 - 0.000101 * T) + Math.sin(3 * M * RAD) * 0.000289;
  const omega = 125.04 - 1934.136 * T;
  const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(omega * RAD);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos(omega * RAD);
  const decl = Math.asin(Math.sin(eps * RAD) * Math.sin(lambda * RAD));
  const y = Math.tan((eps * RAD) / 2) ** 2;
  const eqTime = (4 / RAD) * (y * Math.sin(2 * L0 * RAD) - 2 * e * Math.sin(M * RAD)
    + 4 * e * y * Math.sin(M * RAD) * Math.cos(2 * L0 * RAD) - 0.5 * y * y * Math.sin(4 * L0 * RAD)
    - 1.25 * e * e * Math.sin(2 * M * RAD));   // minutes
  const d = new Date(ms);
  const utcMin = d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60 + d.getUTCMilliseconds() / 60000;
  const tst = (((utcMin + eqTime + 4 * lon) % 1440) + 1440) % 1440;
  const ha = tst / 4 - 180;   // angle horaire, degrés
  const phi = lat * RAD;
  const cosZ = Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(ha * RAD);
  const zenith = Math.acos(Math.max(-1, Math.min(1, cosZ)));
  const az = ((Math.atan2(Math.sin(ha * RAD), Math.cos(ha * RAD) * Math.sin(phi) - Math.tan(decl) * Math.cos(phi)) / RAD) + 180 + 360) % 360;
  return { az, el: 90 - zenith / RAD };
}

const diff = (a, b) => ((a - b + 540) % 360) - 180;   // écart signé a - b dans ]-180, 180]

/** Instants (epoch ms) entre `startMs` et `endMs` où le soleil, au-dessus de l'horizon, passe par l'azimut `target`. */
function crossings(startMs, endMs, lat, lon, target) {
  const out = [];
  const step = 4 * 60000;
  let prev = null;
  for (let t = startMs; t <= endMs; t += step) {
    const p = sunPosition(t, lat, lon);
    const dv = diff(p.az, target);
    if (prev && p.el > 0 && prev.el > -1 && Math.abs(dv) < 30 && Math.abs(prev.dv) < 30 && prev.dv < 0 && dv >= 0) {
      // Affinage par dichotomie (à la seconde près).
      let a = t - step, b = t;
      for (let i = 0; i < 20; i++) {
        const m = (a + b) / 2;
        if (diff(sunPosition(m, lat, lon).az, target) < 0) a = m; else b = m;
      }
      out.push(Math.round((a + b) / 2));
    }
    prev = { el: p.el, dv };
  }
  return out;
}

/** Heures de la Kıble d'une journée [dayStartMs, dayStartMs + 24 h[ :
 *  { face: ms | null (soleil devant soi), back: ms | null (soleil dans le dos) }. */
export function qiblaTimes(dayStartMs, lat, lon) {
  const bearing = qiblaBearing(lat, lon);
  const end = dayStartMs + 86400000;
  return {
    face: crossings(dayStartMs, end, lat, lon, bearing)[0] ?? null,
    back: crossings(dayStartMs, end, lat, lon, (bearing + 180) % 360)[0] ?? null,
  };
}

/** Prochaine journée (dans les `maxDays` jours) où il y a une heure de Kıble « face au soleil ». */
export function nextQibla(dayStartMs, lat, lon, maxDays = 370) {
  const bearing = qiblaBearing(lat, lon);
  for (let i = 1; i <= maxDays; i++) {
    const start = dayStartMs + i * 86400000;
    const face = crossings(start, start + 86400000, lat, lon, bearing)[0];
    if (face) return { days: i, face };
  }
  return null;
}

/** Cap en toutes lettres (16 directions). */
export function cardinal(deg) {
  const names = ["nord", "nord-nord-est", "nord-est", "est-nord-est", "est", "est-sud-est", "sud-est", "sud-sud-est",
    "sud", "sud-sud-ouest", "sud-ouest", "ouest-sud-ouest", "ouest", "ouest-nord-ouest", "nord-ouest", "nord-nord-ouest"];
  return names[Math.round(deg / 22.5) % 16];
}
