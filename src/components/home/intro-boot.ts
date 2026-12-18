import { INTRO_ELIGIBILITY_EVENT, ROOM_READY_EVENT } from "./intro-handoff.ts";

const SEEN = "hasSeenIntro";

/** Phones and tablets get the 720p cut, desktops the 1080p: the room's own phone test (room/probe readPhoneViewport) */
const PHONE_MEDIA = "(max-width: 1023px), (pointer: coarse)";
const PHONE_FILM = "/intro/loaf-intro-mobile.mp4";
const DESKTOP_FILM = "/intro/loaf-intro-desktop.mp4";

/** A skip fades out over this long */
const SKIP_MS = 350;
/** The natural end fades out over this long (matches introOut in globals.css) */
const OUT_MS = 600;
/** The film's length */
const FILM_MS = 10000;
/** Reduce Motion: the first frame holds this long, then goes */
const STILL_MS = 1800;
/** How long playback gets to start before the intro stops waiting on the video */
const START_MS = 3000;
/** On mobile the device probe, decoder check and first frame share this deadline. */
const PHONE_START_MS = 1500;
/** The room never cuts the film sooner than this after the page starts, so a fast load doesn't flash it */
const HANDOFF_MIN_MS = 1200;

/*
 * Runs during the HTML parse, before any of the page's JavaScript and before the first paint.
 * The intro only shows once this script has marked the page with intro-boot, which happens
 * only when someone arrives on the home page fresh — not when they tap over to it from another
 * page, and not with JavaScript off. Anyone who has seen it this visit is marked to skip it,
 * and the film isn't fetched for them at all.
 *
 * Desktops start muted and can fall back to Safari's MP4-as-image playback. Phones wait for
 * RoomGate's existing hardware probe and a smooth, efficient decoder for this exact file.
 * They skip the film on any doubt or playback trouble, without trying a second download.
 *
 * The room loads behind the film (RoomGate decides on it and fetches its chunks and art as soon
 * as the page is up), and once its first view is ready RoomGate announces ROOM_READY_EVENT: the
 * film then fades out as quickly as a skip, no sooner than HANDOFF_MIN_MS into the visit, while
 * the room's shutter already lifts under it. A film that ends first, or a tap, goes as before.
 * Classes go on <html>, which the root layout marks suppressHydrationWarning.
 */
export const INTRO_BOOT = `(function () {
  var d = document.documentElement, c = d.classList;
  try { if (sessionStorage.getItem('${SEEN}')) { c.add('intro-seen'); return; } } catch (e) {}
  // Data saver gets the poster room, so it doesn't get a ten-second film either
  try { if (navigator.connection && navigator.connection.saveData) { c.add('intro-seen'); return; } } catch (e) {}
  var v = null, over = 0, playing = 0, fell = 0, watch = 0, bootAt = Date.now();
  var phone = matchMedia('${PHONE_MEDIA}').matches || /Mobi|Android|iPad|iPhone/.test(navigator.userAgent);
  var reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var film = phone ? '${PHONE_FILM}' : '${DESKTOP_FILM}';
  var lastTime = 0, progressAt = 0;
  function el(id) { return document.getElementById(id); }
  function releaseFilm() {
    if (phone && v) { v.removeAttribute('src'); v.load(); }
  }
  function done(fading) {
    c.add('intro-done');
    c.remove('intro-pending');
    try { sessionStorage.setItem('${SEEN}', 'true'); } catch (e) {}
    clearInterval(watch);
    document.removeEventListener('click', tap);
    document.removeEventListener('keydown', key);
    document.removeEventListener('${INTRO_ELIGIBILITY_EVENT}', eligible);
    document.removeEventListener('${ROOM_READY_EVENT}', ready);
    if (v) {
      v.pause();
      if (!fading) releaseFilm();
    }
  }
  function stop() { if (over) return; over = 1; done(); }
  function end(k, ms) { if (over) return; over = 1; c.add(k); setTimeout(done, ms); }
  function skip() { end('intro-skip', ${SKIP_MS}); }
  function out(ms) { setTimeout(function () { end('intro-out', ${OUT_MS}); }, ms); }
  function tap(e) { if (e.target.closest && e.target.closest('#loaf-intro')) skip(); }
  function key(e) { if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') skip(); }
  // The room behind the film is ready: hand over to it. The film fades out as a skip does, but
  // the page is marked done at the start of the fade, not the end, so the room's shutter starts
  // lifting under it (a cross-fade) instead of after it. Held on screen through the fade by
  // inline styles, which beat intro-done's display: none, and clear of taps meanwhile.
  function handoff() {
    if (over) return;
    over = 1;
    var n = el('loaf-intro');
    if (n) { n.style.display = 'flex'; n.style.pointerEvents = 'none'; }
    c.add('intro-skip');
    done(true);
    setTimeout(function () {
      if (n) n.removeAttribute('style');
      releaseFilm();
    }, ${SKIP_MS} + 50);
  }
  function ready() {
    if (phone && !playing) { stop(); return; }
    setTimeout(handoff, Math.max(0, ${HANDOFF_MIN_MS} - (Date.now() - bootAt)));
  }
  document.addEventListener('click', tap);
  document.addEventListener('keydown', key);
  document.addEventListener('${ROOM_READY_EVENT}', ready);
  setTimeout(skip, ${START_MS + FILM_MS + 4000});

  function fallback() {
    if (playing || fell || over) return;
    if (phone) { stop(); return; }
    fell = 1;
    var s = el('loaf-intro-image');
    if (!s) { skip(); return; }
    s.onload = function () { c.add('intro-film'); out(${FILM_MS}); };
    s.onerror = skip;
    s.src = film;
  }
  function adopt() {
    var n = el('loaf-intro-film');
    if (!n || n === v || over) return;
    var t = v ? v.currentTime : 0;
    v = n;
    n.muted = true;
    n.addEventListener('playing', function () {
      if (playing || fell || over) return;
      playing = 1;
      progressAt = Date.now();
      out(${FILM_MS + 3000});
    });
    if (phone) {
      n.addEventListener('error', stop);
      n.addEventListener('waiting', function () { if (playing) stop(); });
      n.addEventListener('stalled', stop);
    }
    n.addEventListener('ended', function () { end('intro-out', ${OUT_MS}); });
    n.src = film;
    if (t) try { n.currentTime = t; } catch (e) {}
    var p;
    try { p = n.play(); } catch (e) { fallback(); }
    // Removed from the page mid-start: the next tick adopts its replacement
    if (p && p.catch) p.catch(function (e) { if (phone || !(e && e.name === 'AbortError')) fallback(); });
  }
  function tick() {
    if (over) return;
    if (phone && playing && v) {
      if (v.currentTime !== lastTime) { lastTime = v.currentTime; progressAt = Date.now(); }
      if (Date.now() - progressAt >= 750) { stop(); return; }
      // At 24 fps, wait half a second before judging the dropped-frame rate.
      var q = v.getVideoPlaybackQuality && v.getVideoPlaybackQuality();
      if (q && q.totalVideoFrames >= 12 && q.droppedVideoFrames > q.totalVideoFrames * 0.1) { stop(); return; }
    }
    if (!fell) { adopt(); return; }
    var s = el('loaf-intro-image');
    if (s && !s.getAttribute('src')) { s.onerror = skip; s.src = film; }
  }
  function start() {
    if (over) return;
    if (phone && Date.now() - bootAt >= ${PHONE_START_MS}) { stop(); return; }
    watch = setInterval(tick, 250);
    adopt();
  }
  function eligible(e) {
    if (over || !e.detail) { stop(); return; }
    // Reserve the handoff before the room mounts. Keep the film and poster hidden until approved.
    c.add('intro-pending');
    try {
      navigator.mediaCapabilities.decodingInfo({
        type: 'file',
        video: {
          contentType: 'video/mp4; codecs="avc1.4D401F"',
          width: 1280, height: 720, bitrate: 980000, framerate: 24
        }
      }).then(function (info) {
        if (over) return;
        if (!info.supported || !info.smooth || !info.powerEfficient) { stop(); return; }
        c.add('intro-boot');
        c.remove('intro-pending');
        start();
      }).catch(stop);
    } catch (err) { stop(); }
  }
  if (phone) {
    if (reduced || !navigator.mediaCapabilities) { stop(); return; }
    document.addEventListener('${INTRO_ELIGIBILITY_EVENT}', eligible, { once: true });
    setTimeout(fallback, ${PHONE_START_MS});
    return;
  }
  c.add('intro-boot');
  if (reduced) { out(${STILL_MS}); return; }
  start();
  setTimeout(fallback, ${START_MS});
})();`;
