// Coupe du silence au début d'un MP3, entièrement dans le navigateur.
//  1. détection : le MP3 est décodé (Web Audio) et on cherche le premier passage audible ;
//  2. coupe sans réencodage : on garde les trames MP3 à partir du point choisi (aucune perte de qualité) ;
//  3. le fichier coupé remplace l'ancien (même nom) : les Raspis voient le nouveau checksum et le retéléchargent.

const BITRATES = {
  // [version MPEG1 | MPEG2/2.5][couche I, II, III] en kbit/s
  1: { 1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
       2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
       3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] },
  2: { 1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
       2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
       3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] },
};
const SAMPLE_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
const MARGIN = 0.25;        // secondes gardées avant le premier son, pour ne rien rogner
export const MIN_SILENCE = 0.3;  // en dessous, rien à couper

/** En-tête de trame MP3 à `pos`, ou null. */
function frameAt(bytes, pos) {
  if (pos + 4 > bytes.length || bytes[pos] !== 0xff || (bytes[pos + 1] & 0xe0) !== 0xe0) return null;
  const vBits = (bytes[pos + 1] >> 3) & 3;   // 0 = 2.5, 2 = 2, 3 = 1
  const lBits = (bytes[pos + 1] >> 1) & 3;   // 1 = III, 2 = II, 3 = I
  const brIdx = bytes[pos + 2] >> 4;
  const srIdx = (bytes[pos + 2] >> 2) & 3;
  const pad = (bytes[pos + 2] >> 1) & 1;
  if (vBits === 1 || lBits === 0 || brIdx === 0 || brIdx === 15 || srIdx === 3) return null;
  const layer = 4 - lBits;
  const mpeg1 = vBits === 3;
  const bitrate = BITRATES[mpeg1 ? 1 : 2][layer][brIdx] * 1000;
  const sr = SAMPLE_RATES[vBits][srIdx];
  let length;
  let samples;
  if (layer === 1) { length = (Math.floor((12 * bitrate) / sr) + pad) * 4; samples = 384; }
  else if (layer === 2 || mpeg1) { length = Math.floor((144 * bitrate) / sr) + pad; samples = 1152; }
  else { length = Math.floor((72 * bitrate) / sr) + pad; samples = 576; }
  return length > 4 ? { pos, length, duration: samples / sr } : null;
}

/** Découpe un MP3 en trames : { start (fin du tag ID3v2), frames[], tail }. */
export function parseFrames(buffer) {
  const bytes = new Uint8Array(buffer);
  let pos = 0;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {   // "ID3"
    pos = 10 + ((bytes[6] & 0x7f) << 21 | (bytes[7] & 0x7f) << 14 | (bytes[8] & 0x7f) << 7 | (bytes[9] & 0x7f));
    if (bytes[5] & 0x10) pos += 10;   // pied de page ID3v2.4
  }
  // Première trame : on exige que la suivante soit valide aussi (évite les faux départs).
  for (; pos < bytes.length - 4; pos++) {
    const f = frameAt(bytes, pos);
    if (f && frameAt(bytes, pos + f.length)) break;
  }
  const frames = [];
  let info = null;   // trame d'en-tête VBR (Xing / Info) : pas de son, mais durée et table de positionnement
  let t = 0;
  while (pos < bytes.length) {
    const f = frameAt(bytes, pos);
    if (!f) break;
    if (frames.length === 0 && !info) {
      const head = String.fromCharCode(...bytes.subarray(pos + 4, Math.min(pos + 60, bytes.length)));
      const m = /Xing|Info/.exec(head);
      if (m) { info = { ...f, tag: pos + 4 + m.index }; pos += f.length; continue; }
      if (/VBRI/.test(head)) { pos += f.length; continue; }   // en-tête Fraunhofer : simplement retiré
    }
    frames.push({ ...f, time: t });
    t += f.duration;
    pos += f.length;
  }
  return { bytes, frames, info, tailStart: pos, duration: t };
}

/** Début du premier son (en secondes) dans un AudioBuffer décodé. */
export function detectStart(audio) {
  const ch = [...Array(audio.numberOfChannels).keys()].map((i) => audio.getChannelData(i));
  const win = Math.max(1, Math.round(audio.sampleRate * 0.02));   // fenêtres de 20 ms
  const n = ch[0].length;
  let peak = 0;
  for (const c of ch) for (let i = 0; i < n; i += 4) peak = Math.max(peak, Math.abs(c[i]));
  // Seuil prudent, relatif au volume du fichier (≈ -34 dB sous le pic) : une attaque douce de la voix
  // compte comme du son, seul le vrai silence (ou un souffle très faible) est retiré.
  const threshold = Math.max(0.005, peak * 0.02);
  for (let s = 0; s + win <= n; s += win) {
    let sum = 0;
    for (const c of ch) for (let i = s; i < s + win; i++) sum += c[i] * c[i];
    if (Math.sqrt(sum / (win * ch.length)) > threshold) return s / audio.sampleRate;
  }
  return 0;
}

/** Enveloppe (min/max par colonne) des `seconds` premières secondes, pour dessiner la forme d'onde. */
export function envelope(audio, seconds, columns) {
  const data = audio.getChannelData(0);
  const total = Math.min(data.length, Math.round(seconds * audio.sampleRate));
  const step = Math.max(1, Math.floor(total / columns));
  const out = [];
  for (let c = 0; c < columns; c++) {
    let max = 0;
    for (let i = c * step; i < Math.min(total, (c + 1) * step); i++) max = Math.max(max, Math.abs(data[i]));
    out.push(max);
  }
  return out;
}

/** Charge et analyse un MP3 : { buffer, audio, silence, cut }. */
export async function analyse(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(t("téléchargement impossible (HTTP {status})", { status: res.status }));
  const buffer = await res.arrayBuffer();
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  try {
    const audio = await ctx.decodeAudioData(buffer.slice(0));
    const silence = detectStart(audio);
    return { buffer, audio, silence, cut: Math.max(0, silence - MARGIN) };
  } finally {
    ctx.close();
  }
}

/** Nouveau MP3 commençant à `cut` secondes, coupé sur une frontière de trame, sans réencodage. */
export function cutMp3(buffer, cut) {
  const { bytes, frames, info, tailStart } = parseFrames(buffer);
  if (!frames.length) throw new Error(t("fichier MP3 non reconnu"));
  let k = 0;
  while (k + 1 < frames.length && frames[k + 1].time <= cut) k++;
  const kept = frames.slice(k);
  const audio = bytes.subarray(kept[0].pos, tailStart);
  const tail = tailStart < bytes.length ? bytes.subarray(tailStart) : new Uint8Array(0);   // tag ID3v1 éventuel
  const parts = [];
  if (info) parts.push(rewriteXing(bytes, info, kept, audio.length + info.length));
  parts.push(audio, tail);
  return { blob: new Blob(parts, { type: "audio/mpeg" }), cutAt: kept[0].time - frames[0].time };
}

/** Copie de la trame Xing/Info avec le nombre de trames, la taille et la table de positionnement à jour,
 *  pour que les lecteurs affichent la bonne durée et se positionnent correctement après la coupe. */
function rewriteXing(bytes, info, kept, total) {
  const frame = bytes.slice(info.pos, info.pos + info.length);
  const view = new DataView(frame.buffer);
  let o = info.tag - info.pos + 4;
  if (o + 4 > frame.length) return frame;
  const flags = view.getUint32(o); o += 4;
  if (flags & 1) { view.setUint32(o, kept.length); o += 4; }
  if (flags & 2) { view.setUint32(o, total); o += 4; }
  if ((flags & 4) && o + 100 <= frame.length) {
    const start = kept[0].time;
    const duration = kept[kept.length - 1].time + kept[kept.length - 1].duration - start;
    let j = 0;
    let offset = info.length;
    for (let i = 0; i < 100; i++) {
      const target = start + (duration * i) / 100;
      while (j + 1 < kept.length && kept[j + 1].time <= target) { offset += kept[j].length; j++; }
      frame[o + i] = Math.min(255, Math.floor((offset / total) * 256));
    }
  }
  return frame;
}
