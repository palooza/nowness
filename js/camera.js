// takePhoto() resolves with one photo, several (chosen from the phone's photos), or null.
// An in-app camera, so a photo can be taken without leaving the page or stopping the recording.
// Falls back to the phone's own camera or photo picker when the browser can't show a viewfinder here.

const $ = id => document.getElementById(id);
let stream = null, facing = 'environment', done = null;

export function takePhoto({ listening = false } = {}) {
  return new Promise(resolve => {
    done = resolve;
    $('camNote').hidden = !listening;
    $('camera').hidden = false;
    document.body.classList.add('camera-open');
    startStream().catch(() => { close(null); pickFile(true).then(resolve); done = null; });
  });
}

async function startStream() {
  stopStream();
  setZoom(1, true);
  stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false,
  });
  const v = $('viewfinder');
  v.srcObject = stream;
  await v.play().catch(() => {});
}

// ---------- pinch to zoom ----------
// Two fingers zoom the camera, not the page (which would push the shutter off the screen).
// Where the camera itself can zoom (Chrome on Android), the lens zooms; elsewhere the view is cropped,
// and the photo is cropped the same way.
let zoom = 1, lens = null, pinch = null, zoomTimer;
const MAX_CROP = 5;
function lensRange() {
  const track = stream?.getVideoTracks()[0];
  const cap = track?.getCapabilities?.().zoom;
  return cap && cap.max > cap.min ? { track, min: cap.min, max: cap.max } : null;
}
function setZoom(z, quiet) {
  lens = lensRange();
  const [min, max] = lens ? [lens.min, lens.max] : [1, MAX_CROP];
  zoom = Math.min(max, Math.max(min, z));
  if (lens) { lens.track.applyConstraints({ advanced: [{ zoom }] }).catch(() => {}); $('viewfinder').style.transform = ''; }
  else $('viewfinder').style.transform = zoom > 1 ? `scale(${zoom})` : '';
  const label = $('camZoom');
  clearTimeout(zoomTimer);
  label.hidden = quiet;
  label.textContent = zoom.toFixed(1) + '×';
  if (!quiet) zoomTimer = setTimeout(() => { label.hidden = true; }, 900);
}
const spread = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
const cam = $('camera');
cam.addEventListener('touchstart', e => { if (e.touches.length === 2) pinch = { d: spread(e.touches), z: zoom }; }, { passive: true });
cam.addEventListener('touchmove', e => {
  if (e.touches.length !== 2 || !pinch) return;
  e.preventDefault();
  setZoom(pinch.z * spread(e.touches) / pinch.d);
}, { passive: false });
cam.addEventListener('touchend', e => { if (e.touches.length < 2) pinch = null; }, { passive: true });
for (const g of ['gesturestart', 'gesturechange']) cam.addEventListener(g, e => e.preventDefault(), { passive: false });   // iPhone's own page zoom

function stopStream() {
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
}

function close(result) {
  stopStream();
  $('viewfinder').srcObject = null;
  $('camera').hidden = true;
  document.body.classList.remove('camera-open');
  const d = done;
  done = null;
  d?.(result);
}

async function capture() {
  const track = stream?.getVideoTracks()[0];
  if (!track) return;
  $('shutter').disabled = true;
  flash();
  let blob = null;
  const cropped = !lens && zoom > 1;
  try {
    // Full-resolution still where the browser offers it (Chrome on Android). It carries the lens zoom.
    if ('ImageCapture' in window && !cropped) blob = await new ImageCapture(track).takePhoto();
  } catch {}
  if (!blob) {
    const v = $('viewfinder');
    const c = document.createElement('canvas');
    const w = v.videoWidth / (cropped ? zoom : 1), h = v.videoHeight / (cropped ? zoom : 1);
    c.width = Math.round(w); c.height = Math.round(h);
    c.getContext('2d').drawImage(v, (v.videoWidth - w) / 2, (v.videoHeight - h) / 2, w, h, 0, 0, c.width, c.height);
    blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
  }
  $('shutter').disabled = false;
  close(blob);
}

function flash() {
  const f = $('camFlash');
  f.classList.remove('go');
  void f.offsetWidth;
  f.classList.add('go');
}

// The phone's own picker. capture=true asks for the camera directly.
export function pickFile(capture) {
  return new Promise(resolve => {
    const input = $('photoFile');
    if (capture) input.setAttribute('capture', 'environment'); else input.removeAttribute('capture');
    input.multiple = !capture;
    input.value = '';
    let settled = false;
    const finish = f => { if (!settled) { settled = true; resolve(f || null); } };
    input.onchange = () => finish(capture ? input.files[0] : [...input.files]);
    input.oncancel = () => finish(null);
    input.click();
  });
}

$('shutter').onclick = capture;
$('camClose').onclick = () => close(null);
$('camFlip').onclick = () => { facing = facing === 'environment' ? 'user' : 'environment'; startStream().catch(() => {}); };
$('camLibrary').onclick = async () => {
  const d = done;
  done = null;
  stopStream();
  const f = await pickFile(false);
  done = d;
  if (f?.length) close(await byTimeTaken(f)); else startStream().catch(() => close(null));
};

// When a photo was taken, in ms: the camera's own stamp inside the file (EXIF) when there is one,
// otherwise the file's date. Each file gets a `takenAt` so the card can keep it.
async function timeTaken(file) {
  try {
    const v = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (v.getUint16(0) === 0xffd8) {
      for (let o = 2; o + 4 < v.byteLength;) {
        const marker = v.getUint16(o), size = v.getUint16(o + 2);
        if (marker === 0xffe1 && v.getUint32(o + 4) === 0x45786966) {   // APP1 "Exif"
          const tiff = o + 10, le = v.getUint16(tiff) === 0x4949;
          const u16 = p => v.getUint16(p, le), u32 = p => v.getUint32(p, le);
          const find = (ifd, tag) => {
            for (let i = 0, n = u16(ifd); i < n; i++) { const e = ifd + 2 + i * 12; if (u16(e) === tag) return e; }
          };
          const str = e => { let s = ''; for (let i = 0, p = tiff + u32(e + 8); i < 19; i++) s += String.fromCharCode(v.getUint8(p + i)); return s; };
          const ifd0 = tiff + u32(tiff + 4);
          const sub = find(ifd0, 0x8769);
          const e = (sub && (find(tiff + u32(sub + 8), 0x9003) || find(tiff + u32(sub + 8), 0x9004))) || find(ifd0, 0x0132);
          const m = e && str(e).match(/^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/);
          if (m) return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
          break;
        }
        if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
        o += 2 + size;
      }
    }
  } catch {}
  return file.lastModified || Date.now();
}
async function byTimeTaken(files) {
  const timed = await Promise.all(files.map(async (f, i) => ({ f, i, t: await timeTaken(f) })));
  timed.sort((a, b) => a.t - b.t || a.f.name.localeCompare(b.f.name, undefined, { numeric: true }) || a.i - b.i);
  return timed.map(x => { x.f.takenAt = x.t; return x.f; });
}
