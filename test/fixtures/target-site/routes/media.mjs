/*
 * Real media payloads and the media probe pages.
 *
 * The WebM and MP4 are real, playable files (a 32x32 colour frame
 * and a sine tone, two seconds), generated once with ffmpeg and
 * embedded base64 so the fixture stays dependency-free:
 *
 *   ffmpeg -f lavfi -i color=c=red:s=32x32:r=5:d=2 \
 *     -f lavfi -i sine=frequency=440:duration=2 \
 *     -c:v libvpx-vp9 -b:v 20k -c:a libopus -b:a 16k -ac 1 \
 *     -shortest media.webm
 *   ffmpeg -f lavfi -i color=c=blue:s=32x32:r=5:d=2 \
 *     -f lavfi -i sine=frequency=660:duration=2 \
 *     -c:v libx264 -preset veryfast -crf 40 -pix_fmt yuv420p \
 *     -c:a aac -b:a 32k -ac 1 -movflags +faststart \
 *     -shortest media.mp4
 *
 * The WAV is generated here: two seconds of 440 Hz sine, 8 kHz
 * mono 16-bit PCM.
 */
import { page, send } from '../http-helpers.mjs';

const WEBM = Buffer.from(
  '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' +
  'AobwgU4='  +
  '', 'base64');
const MP4 = Buffer.from(
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAfWbW9vdgAAAGxtdmhkAAAAAAAAAAAA' +
  'AAAAAACsRAABWIgAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAA' +
  'AABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAwd0cmFrAAAAXHRraGQAAAADAAAA' +
  'AAAAAAAAAAABAAAAAAABWIgAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAA' +
  'AAAAAAAAAABAAAAAACAAAAAgAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAViIAAAQAAABAAAA' +
  'AAJ/bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAUABVxAAAAAAALWhkbHIAAAAAAAAAAHZp' +
  'ZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACKm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAA' +
  'ACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAepzdGJsAAAAvnN0c2QAAAAAAAAA' +
  'AQAAAK5hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAACAAIABIAAAASAAAAAAAAAABFUxhdmM2' +
  'My4yNC4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANGF2Y0MBZAAK/+EAGGdkAAqs2UlsBEAA' +
  'AAMAQAAAAwKDxIllgAEABWjvg5yw/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAA0M' +
  'AAAAAAAAABhzdHRzAAAAAAAAAAEAAAAKAAAIAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAYGN0dHMA' +
  'AAAAAAAACgAAAAEAABAAAAAAAQAAKAAAAAABAAAQAAAAAAEAAAAAAAAAAQAACAAAAAABAAAoAAAA' +
  'AAEAABAAAAAAAQAAAAAAAAABAAAIAAAAAAEAABAAAAAAKHN0c2MAAAAAAAAAAgAAAAEAAAACAAAA' +
  'AQAAAAIAAAABAAAAAQAAADxzdHN6AAAAAAAAAAAAAAAKAAAC0AAAAA8AAAAMAAAADAAAAAwAAAAN' +
  'AAAADgAAAAwAAAAMAAAADQAAADRzdGNvAAAAAAAAAAkAAAgGAAALXAAADbEAAA/gAAAR4gAAFBkA' +
  'ABbSAAAZRwAAHAoAAAP5dHJhawAAAFx0a2hkAAAAAwAAAAAAAAAAAAAAAgAAAAAAAViIAAAAAAAA' +
  'AAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAA' +
  'JGVkdHMAAAAcZWxzdAAAAAAAAAABAAFYiAAABAAAAQAAAAADcW1kaWEAAAAgbWRoZAAAAAAAAAAA' +
  'AAAAAAAArEQAAWAAVcQAAAAAAC1oZGxyAAAAAAAAAABzb3VuAAAAAAAAAAAAAAAAU291bmRIYW5k' +
  'bGVyAAAAAxxtaW5mAAAAEHNtaGQAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1' +
  'cmwgAAAAAQAAAuBzdGJsAAAAfnN0c2QAAAAAAAAAAQAAAG5tcDRhAAAAAAAAAAEAAAAAAAAAAAAB' +
  'ABAAAAAArEQAAAAAADZlc2RzAAAAAAOAgIAlAAIABICAgBdAFQAAAAAAfQAAAGGOBYCAgAUSCFbl' +
  'AAaAgIABAgAAABRidHJ0AAAAAAAAfQAAAGGOAAAAGHN0dHMAAAAAAAAAAQAAAFgAAAQAAAAAZHN0' +
  'c2MAAAAAAAAABwAAAAEAAAABAAAAAQAAAAIAAAAJAAAAAQAAAAQAAAAIAAAAAQAAAAUAAAAJAAAA' +
  'AQAAAAcAAAAIAAAAAQAAAAgAAAAJAAAAAQAAAAkAAAAaAAAAAQAAAXRzdHN6AAAAAAAAAAAAAABY' +
  'AAAAdwAAACYAAABKAAAARAAAAEgAAABGAAAASQAAAEcAAAA7AAAAPAAAAD4AAAA8AAAAPAAAADoA' +
  'AAA9AAAAPQAAAD8AAAA+AAAAPAAAAEEAAABCAAAAQAAAADwAAAA8AAAAPgAAAD4AAAA/AAAAQQAA' +
  'AD4AAAA9AAAAPwAAAD0AAAA9AAAAPQAAAD0AAAA7AAAAPQAAAE0AAABMAAAATAAAAE4AAABPAAAA' +
  'TgAAAE4AAABQAAAASgAAAFAAAABKAAAATgAAAFAAAABOAAAATQAAAEwAAABPAAAASwAAAEsAAABK' +
  'AAAAUAAAAEwAAABPAAAATgAAAE8AAABMAAAASwAAAFEAAABKAAAATQAAAFEAAABPAAAATwAAAE4A' +
  'AABNAAAATwAAAE8AAABPAAAASQAAAEsAAABNAAAASQAAAEsAAABUAAAASwAAAE4AAABNAAAATgAA' +
  'AFAAAAB7AAAAXwAAADRzdGNvAAAAAAAAAAkAAArlAAALaAAADb0AAA/sAAAR7wAAFCcAABbeAAAZ' +
  'UwAAHBcAAAAac2dwZAEAAAByb2xsAAAAAgAAAAH//wAAABxzYmdwAAAAAHJvbGwAAAABAAAAWAAA' +
  'AAEAAABidWR0YQAAAFptZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAA' +
  'AC1pbHN0AAAAJal0b28AAAAdZGF0YQAAAAEAAAAATGF2ZjYzLjE2LjEwMAAAAAhmcmVlAAAcNm1k' +
  'YXQAAAKsBgX//6jcRem95tlIt5Ys2CDZI+7veDI2NCAtIGNvcmUgMTY0IHIzMTA4IDMxZTE5Zjkg' +
  'LSBILjI2NC9NUEVHLTQgQVZDIGNvZGVjIC0gQ29weWxlZnQgMjAwMy0yMDIzIC0gaHR0cDovL3d3' +
  'dy52aWRlb2xhbi5vcmcveDI2NC5odG1sIC0gb3B0aW9uczogY2FiYWM9MSByZWY9MSBkZWJsb2Nr' +
  'PTE6MDowIGFuYWx5c2U9MHgzOjB4MTEzIG1lPWhleCBzdWJtZT0yIHBzeT0xIHBzeV9yZD0xLjAw' +
  'OjAuMDAgbWl4ZWRfcmVmPTAgbWVfcmFuZ2U9MTYgY2hyb21hX21lPTEgdHJlbGxpcz0wIDh4OGRj' +
  'dD0xIGNxbT0wIGRlYWR6b25lPTIxLDExIGZhc3RfcHNraXA9MSBjaHJvbWFfcXBfb2Zmc2V0PTAg' +
  'dGhyZWFkcz0xIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2lt' +
  'YXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJm' +
  'cmFtZXM9MyBiX3B5cmFtaWQ9MiBiX2FkYXB0PTEgYl9iaWFzPTAgZGlyZWN0PTEgd2VpZ2h0Yj0x' +
  'IG9wZW5fZ29wPTAgd2VpZ2h0cD0xIGtleWludD0yNTAga2V5aW50X21pbj01IHNjZW5lY3V0PTQw' +
  'IGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9MTAgcmM9Y3JmIG1idHJlZT0xIGNyZj00MC4w' +
  'IHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6' +
  'MS4wMACAAAAAHGWIhAAT/4kBsNj/mVuvsSP6Qo4pTdjzXmmJ8eEAAAALQZokGIJf1q9OtsDeAgBM' +
  'YXZjNjMuMjQuMTAwAAKgqBHYI4JAxnI68zUuWuSS0lpJEhBBReu9KU7OcIIKqoIKtUIQK1IQgKiA' +
  'atUIQrUIAQBq1QhqrWoCpAKkICJBERIRFFERRIQgECAEURERIRFFFFFFFEiIiKJCEAAACKKKIiiR' +
  'wAAAAAhBnkJCCH+YgQFkjdxw4/+fPGv/7D/y9urBKUBCBCBCBBBcSkpGMYkYkYkYhFFwASj0CPYR' +
  'hpRDoRSePXeDT26vpq5d3I5Vye0jLvcqBMJznfzJ/8Y+SKJggxfxil/DAfxHiE4n8MAiBMAqXTAA' +
  'XFQCkwVBIAoABNwBBDQHGlEOhFKszN/+P+Pr/8/pqW0qMdO+ZL75gDBStKUpLyzjv33X3r3UqxFy' +
  'EC4TClaJgJiYJgAKkwBYAKJAAXAuOAD6NAcaUQ6EUnje3/1/v/P/z9cTRYVZ5qrTnGcN2oS1ylLX' +
  'Tx4IylrnrelJOsk6oEJLkhMpACKCYBCYACZewFRQLAKATgACbgEANBUDDSiHQilts/+v9vr/5+pq' +
  '7mscbxbwovOYCMESlKYmJQ8IwbIorIosvRZGxKSKQErABcRBwARBMiAEwC8FAC4QBMcBAjQHOkEO' +
  'hFJy7f/T+/8//P01dlinXbvpp2g3qqG/fTfTfLy5o79919917rqXooFKhxCRD0AqF14EAcAAFoIA' +
  'CwFQITAkAAhwAPg0DxpRDoRSd97f+n9/x/8/WpcDQPSla3yF4WJ55znu5fmcMZ6vYsBSBSakxMhQ' +
  'bdVZpCgCYiDgAgC5EALyAIpAEgAutTgBAjQIyiGGlEOiEWmHZ/9P9fr/5+ru7SRRw8Be+72jIoUX' +
  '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'  +
  '', 'base64');

function wav() {
  const rate = 8000;
  const samples = rate * 2;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + samples * 2, 4);
  buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) {
    buffer.writeInt16LE(
      Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)),
      44 + i * 2);
  }
  return buffer;
}
const WAV = wav();

export function handleMediaFile(res, kind) {
  if (kind === 'webm') {
    return send(res, 200, WEBM, { 'content-type': 'video/webm' });
  }
  if (kind === 'mp4') {
    return send(res, 200, MP4, { 'content-type': 'video/mp4' });
  }
  return send(res, 200, WAV, { 'content-type': 'audio/wav' });
}

/*
 * The media probe page: real audio/video elements for each format,
 * an open-shadow audio element, and helpers the spec drives -
 * artwork in its relative, absolute and cross-origin forms (the
 * cross-origin form swaps 127.0.0.1 for localhost, the same
 * fixture on another origin), a nested cross-origin frame with and
 * without delegation, and a detached audio element.
 */
export function handleMediaProbe(res) {
  send(res, 200, page('Media Probe',
    '<h1>Media Probe</h1>' +
    '<audio id="wav" src="/media.wav" loop></audio>' +
    '<video id="webm" src="/media.webm" loop muted></video>' +
    '<video id="mp4" src="/media.mp4" loop muted></video>' +
    '<div id="shadow-host"></div>' +
    '<script>' +
    'var shadow = document.getElementById("shadow-host")' +
    '  .attachShadow({ mode: "open" });' +
    'var shadowAudio = document.createElement("audio");' +
    'shadowAudio.id = "shadow-audio";' +
    'shadowAudio.src = "/media.wav";' +
    'shadowAudio.loop = true;' +
    'shadow.appendChild(shadowAudio);' +
    'window.__shadowAudio = shadowAudio;' +
    'window.__crossOrigin = new URL(document.baseURI).origin' +
    '  .replace("127.0.0.1", "localhost");' +
    'window.__nativeArtwork = function () {' +
    '  var md = navigator.mediaSession.metadata;' +
    '  if (!md) return null;' +
    '  var get = Object.getOwnPropertyDescriptor(' +
    '    MediaMetadata.prototype, "artwork").get;' +
    '  return get.call(md).map(function (a) { return a.src; });' +
    '};' +
    'window.__nativeChapterArtwork = function () {' +
    '  var md = navigator.mediaSession.metadata;' +
    '  var desc = Object.getOwnPropertyDescriptor(' +
    '    MediaMetadata.prototype, "chapterInfo");' +
    '  if (!md || !desc || !desc.get) return null;' +
    '  return desc.get.call(md).map(function (c) {' +
    '    return c.artwork.map(function (a) { return a.src; });' +
    '  });' +
    '};' +
    '</script>'));
}

/*
 * The nested-frame media page, embedded cross-origin by the spec:
 * it reports what its delegation lets it do - fullscreen, EME,
 * clipboard write, audible and muted playback - so the spec can
 * judge the bare embed against the delegated one.
 */
export function handleMediaInner(res) {
  send(res, 200, page('Media Inner',
    '<h1>Media Inner</h1>' +
    '<audio id="inner-audio" src="/media.wav" loop></audio>' +
    '<script>' +
    'window.__innerProbe = async function () {' +
    '  var out = { fullscreenEnabled: document.fullscreenEnabled };' +
    '  try {' +
    '    await document.documentElement.requestFullscreen();' +
    '    out.fullscreen = "ok";' +
    '    await document.exitFullscreen();' +
    '  } catch (err) { out.fullscreen = err.name; }' +
    '  try {' +
    '    await navigator.requestMediaKeySystemAccess(' +
    '      "org.w3.clearkey", [{ initDataTypes: ["keyids"],' +
    '        videoCapabilities: [{ contentType:' +
    '          "video/mp4; codecs=\\"avc1.64001f\\"" }] }]);' +
    '    out.eme = "ok";' +
    '  } catch (err) { out.eme = err.name; }' +
    '  try {' +
    '    await navigator.clipboard.writeText("inner");' +
    '    out.clipboardWrite = "ok";' +
    '  } catch (err) { out.clipboardWrite = err.name; }' +
    '  var audio = document.getElementById("inner-audio");' +
    '  try { await audio.play(); out.audiblePlay = "ok"; }' +
    '  catch (err) { out.audiblePlay = err.name; }' +
    '  audio.pause(); audio.muted = true;' +
    '  try { await audio.play(); out.mutedPlay = "ok"; }' +
    '  catch (err) { out.mutedPlay = err.name; }' +
    '  audio.pause();' +
    '  return out;' +
    '};' +
    '</script>'));
}
