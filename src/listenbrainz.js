/**
 * ListenBrainz Vinyl Player Integration for Media-Dex
 * Live listening status & 30-day telemetry via public ListenBrainz API v1
 */

import { esc, sanitizeUrl } from './utils.js';

const API_BASE = 'https://api.listenbrainz.org/1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CAA_ID_RE = /^\d+$/;

export function buildCoverArtUrl(mbidMapping) {
  if (!mbidMapping || typeof mbidMapping !== 'object') return '';
  const mbid = typeof mbidMapping.caa_release_mbid === 'string'
    ? mbidMapping.caa_release_mbid.trim()
    : '';
  if (!UUID_RE.test(mbid)) return '';

  const rawId = mbidMapping.caa_id != null ? String(mbidMapping.caa_id).trim() : '';
  const rawUrl = (CAA_ID_RE.test(rawId) && Number(rawId) > 0)
    ? `https://archive.org/download/mbid-${mbid}/mbid-${mbid}-${rawId}_thumb250.jpg`
    : `https://coverartarchive.org/release/${mbid}/front-250`;

  const safe = sanitizeUrl(rawUrl);
  return safe === '#' ? '' : safe;
}

export function parseListenTrack(listen, isPlayingNow, username = '') {
  const meta = listen?.track_metadata || {};
  const mbidMap = meta.mbid_mapping || {};

  const title = (typeof meta.track_name === 'string' && meta.track_name.trim())
    ? meta.track_name.trim()
    : 'UNKNOWN TRACK';
  const artist = (typeof meta.artist_name === 'string' && meta.artist_name.trim())
    ? meta.artist_name.trim()
    : 'UNKNOWN ARTIST';
  const album = typeof meta.release_name === 'string' ? meta.release_name.trim() : '';

  const recMbid = typeof mbidMap.recording_mbid === 'string' ? mbidMap.recording_mbid.trim() : '';
  const encUser = username ? encodeURIComponent(username) : '';
  const rawUrl = UUID_RE.test(recMbid)
    ? `https://musicbrainz.org/recording/${recMbid}`
    : (encUser ? `https://listenbrainz.org/user/${encUser}/` : '#');

  const isPlaying = Boolean(isPlayingNow);
  const rawTs = listen?.listened_at;
  const timestamp = isPlaying
    ? null
    : (rawTs != null && Number.isFinite(Number(rawTs)) ? Number(rawTs) : null);

  return {
    title,
    artist,
    album,
    url: sanitizeUrl(rawUrl),
    timestamp,
    isPlaying,
    coverUrl: buildCoverArtUrl(mbidMap)
  };
}

export function sumLast30DaysActivity(activity, nowSec = Math.floor(Date.now() / 1000)) {
  if (!Array.isArray(activity) || activity.length === 0) return null;
  const cutoff = nowSec - 30 * 86400;
  let total = 0;
  let matched = false;

  for (const bucket of activity) {
    const fromTs = Number(bucket?.from_ts);
    const count = Number(bucket?.listen_count);
    if (Number.isFinite(fromTs) && fromTs >= cutoff && Number.isFinite(count) && count >= 0) {
      total += count;
      matched = true;
    }
  }

  return matched ? total : null;
}

export function createStandbyGuard(threshold = 2) {
  let count = 0;
  return {
    recordFailure(hasValidTrack) {
      count += 1;
      return count >= threshold || !hasValidTrack;
    },
    recordSuccess() {
      count = 0;
    },
    getCount() {
      return count;
    }
  };
}

function parseRateLimitResetIn(headers) {
  const raw = headers?.get?.('X-RateLimit-Reset-In');
  if (raw == null || raw.trim() === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export async function safeFetchJson(url, options = {}) {
  try {
    const res = await fetch(url, options);
    const rateLimitResetIn = parseRateLimitResetIn(res.headers);

    if (res.status === 204) {
      return { ok: true, status: 204, data: null, rateLimitResetIn };
    }
    if (res.status === 429) {
      return { ok: false, status: 429, data: null, rateLimitResetIn };
    }

    const contentType = res.headers?.get?.('content-type') || '';
    if (!res.ok || !contentType.toLowerCase().includes('application/json')) {
      return { ok: false, status: res.status, data: null, rateLimitResetIn };
    }

    try {
      const data = await res.json();
      return { ok: true, status: res.status, data, rateLimitResetIn };
    } catch {
      return { ok: false, status: res.status, data: null, rateLimitResetIn };
    }
  } catch {
    return { ok: false, status: 0, data: null, rateLimitResetIn: null };
  }
}

async function lookupItunesCover(artist, title) {
  try {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(`${artist} ${title}`)}&entity=song&limit=1`,
      { signal: AbortSignal.timeout(3500), priority: 'low' }
    );
    if (!res.ok) return '';
    const data = await res.json();
    const match = data.results?.[0];
    const itArtist = (match?.artistName || '').trim().toLowerCase();
    const qArtist = artist.trim().toLowerCase();
    const isMatch = Boolean(itArtist && qArtist) && (itArtist.includes(qArtist) || qArtist.includes(itArtist));
    if (isMatch && match?.artworkUrl100) {
      const safe = sanitizeUrl(match.artworkUrl100.replace('100x100bb', '600x600bb'));
      return safe === '#' ? '' : safe;
    }
  } catch (err) {
    console.debug('iTunes cover lookup failed:', err);
  }
  return '';
}

export async function initListenBrainz(config = {}) {
  const username = typeof config?.username === 'string' ? config.username.trim() : '';
  const encUser = username ? encodeURIComponent(username) : '';
  const profileUrl = encUser ? `https://listenbrainz.org/user/${encUser}/` : '#';
  const statsUrl = encUser ? `https://listenbrainz.org/user/${encUser}/stats/` : '#';

  const elements = {
    title: document.getElementById('lbTrackTitle'),
    artist: document.getElementById('lbTrackArtist'),
    album: document.getElementById('lbTrackAlbum'),
    badge: document.getElementById('lbStatusBadge'),
    recordGroup: document.getElementById('lbRecordGroup'),
    tonearm: document.getElementById('lbTonearm'),
    timeLabel: document.getElementById('lbTimeLabel'),
    eq: document.querySelector('.lb-eq'),
    vinylArt: document.getElementById('lbVinylArt'),
    time: document.getElementById('lbTrackTime'),
    trackLink: document.getElementById('lbTrackLink'),
    led: document.getElementById('lbPowerLed'),
    stage: document.querySelector('.lb-stage-trigger'),
    lifetimeListensChip: document.getElementById('lbLifetimeListens'),
    monthlyListensVal: document.getElementById('lbMonthlyListensVal'),
    monthlyArtistsVal: document.getElementById('lbMonthlyArtistsVal'),
    monthlyTracksVal: document.getElementById('lbMonthlyTracksVal'),
    topArtistsList: document.getElementById('lbTopArtistsList'),
    topTracksList: document.getElementById('lbTopTracksList'),
    profileLink: document.getElementById('lbProfileLink')
  };

  if (elements.vinylArt && !elements.vinylArt.dataset.lbErrorBound) {
    elements.vinylArt.dataset.lbErrorBound = 'true';
    elements.vinylArt.addEventListener('error', () => {
      elements.vinylArt.setAttribute('href', '');
    });
  }

  const updateProfileLink = () => {
    if (elements.profileLink) {
      elements.profileLink.href = sanitizeUrl(profileUrl);
    }
  };

  const formatRelativeTime = (uts) => {
    if (!uts) return 'STANDBY';
    const sec = Math.max(0, Math.floor(Date.now() / 1000 - Number(uts)));
    if (sec < 60) return 'JUST NOW';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}M AGO`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}H AGO`;
    return `${Math.floor(hr / 24)}D AGO`;
  };

  const setTelemetryStandby = () => {
    const hasRenderedArtists = elements.topArtistsList &&
      elements.topArtistsList.children.length > 0 &&
      !elements.topArtistsList.querySelector('.skeleton');
    if (elements.topArtistsList && !hasRenderedArtists) {
      elements.topArtistsList.innerHTML = '<div class="lb-rank-item"><span class="lb-rank-num">--</span><span class="lb-rank-name">STANDBY</span><span class="lb-rank-count">0 LISTENS</span></div>';
    }
    const hasRenderedTracks = elements.topTracksList &&
      elements.topTracksList.children.length > 0 &&
      !elements.topTracksList.querySelector('.skeleton');
    if (elements.topTracksList && !hasRenderedTracks) {
      elements.topTracksList.innerHTML = '<div class="lb-rank-item"><span class="lb-rank-num">--</span><span class="lb-rank-name">STANDBY</span><span class="lb-rank-count">0 LISTENS</span></div>';
    }
  };

  const setStandby = () => {
    if (elements.badge) {
      elements.badge.textContent = 'STANDBY';
      elements.badge.classList.remove('badge-live');
    }
    if (elements.title) elements.title.textContent = 'OFFLINE / STANDBY';
    if (elements.artist) elements.artist.textContent = 'STANDBY';
    if (elements.album) elements.album.textContent = 'STANDBY';
    if (elements.timeLabel) elements.timeLabel.textContent = 'STATUS //';
    if (elements.time) elements.time.textContent = 'STANDBY';
    if (elements.recordGroup) elements.recordGroup.classList.remove('is-playing');
    if (elements.tonearm) elements.tonearm.classList.remove('is-playing');
    if (elements.eq) elements.eq.classList.remove('is-active');
    if (elements.led) elements.led.classList.remove('is-live');
    if (elements.vinylArt) elements.vinylArt.setAttribute('href', '');
    if (elements.trackLink) {
      elements.trackLink.setAttribute('role', 'link');
      elements.trackLink.setAttribute('aria-disabled', 'true');
      elements.trackLink.removeAttribute('href');
      elements.trackLink.setAttribute('tabindex', '-1');
      elements.trackLink.removeAttribute('target');
    }
    updateProfileLink();
  };

  if (!username) {
    setStandby();
    setTelemetryStandby();
    return;
  }

  let hasValidTrack = false;
  let inFlightTrack = false;
  let lastFetchTime = 0;
  let rateLimitUntil = 0;
  const standbyGuard = createStandbyGuard(2);

  const applyRateLimit = (res) => {
    if (res?.status === 429) {
      const waitSec = res.rateLimitResetIn ?? 30;
      rateLimitUntil = Math.max(rateLimitUntil, Date.now() + Math.max(5, waitSec) * 1000);
    }
  };

  const handleTrackFailure = () => {
    if (standbyGuard.recordFailure(hasValidTrack)) {
      setStandby();
    }
  };

  const fetchTrack = async () => {
    if (inFlightTrack || Date.now() < rateLimitUntil) return;
    inFlightTrack = true;
    try {
      const opts = () => ({ signal: AbortSignal.timeout(6000), priority: 'low' });
      const [playingRes, countRes] = await Promise.all([
        safeFetchJson(`${API_BASE}/user/${encUser}/playing-now`, opts()),
        safeFetchJson(`${API_BASE}/user/${encUser}/listen-count`, opts())
      ]);

      applyRateLimit(playingRes);
      applyRateLimit(countRes);

      const lifetimeCount = countRes.ok ? countRes.data?.payload?.count : null;
      if (lifetimeCount != null && Number.isFinite(Number(lifetimeCount)) && elements.lifetimeListensChip) {
        elements.lifetimeListensChip.textContent = `LIFETIME // ${Number(lifetimeCount).toLocaleString('en-US')} LISTENS`;
      }

      let rawListen = null;
      let isPlayingNow = false;

      const playingList = playingRes.ok ? playingRes.data?.payload?.listens : null;
      if (Array.isArray(playingList) && playingList.length > 0) {
        rawListen = playingList[0];
        isPlayingNow = true;
      } else if (playingRes.status !== 429) {
        const recentRes = await safeFetchJson(`${API_BASE}/user/${encUser}/listens?count=1`, opts());
        applyRateLimit(recentRes);
        const recentList = recentRes.ok ? recentRes.data?.payload?.listens : null;
        if (Array.isArray(recentList) && recentList.length > 0) {
          rawListen = recentList[0];
          isPlayingNow = false;
        }
      }

      if (!rawListen) {
        handleTrackFailure();
        return;
      }

      const track = parseListenTrack(rawListen, isPlayingNow, username);
      let coverUrl = track.coverUrl;
      if (!coverUrl) {
        coverUrl = await lookupItunesCover(track.artist, track.title);
      }

      if (elements.vinylArt) {
        const safeCover = coverUrl ? sanitizeUrl(coverUrl) : '';
        elements.vinylArt.setAttribute('href', safeCover && safeCover !== '#' ? safeCover : '');
      }

      if (elements.title) elements.title.textContent = track.title;
      if (elements.artist) elements.artist.textContent = track.artist;
      if (elements.album) elements.album.textContent = track.album || '[SINGLE / NO ALBUM]';

      if (elements.trackLink) {
        elements.trackLink.href = track.url;
        elements.trackLink.target = '_blank';
        elements.trackLink.removeAttribute('role');
        elements.trackLink.removeAttribute('aria-disabled');
        elements.trackLink.removeAttribute('tabindex');
      }

      if (track.isPlaying) {
        if (elements.recordGroup) elements.recordGroup.classList.add('is-playing');
        if (elements.tonearm) elements.tonearm.classList.add('is-playing');
        if (elements.badge) {
          elements.badge.textContent = '● ON AIR';
          elements.badge.classList.add('badge-live');
        }
        if (elements.eq) elements.eq.classList.add('is-active');
        if (elements.led) elements.led.classList.add('is-live');
        if (elements.timeLabel) elements.timeLabel.textContent = 'STATUS //';
        if (elements.time) elements.time.textContent = 'PLAYING NOW';
      } else {
        if (elements.recordGroup) elements.recordGroup.classList.remove('is-playing');
        if (elements.tonearm) elements.tonearm.classList.remove('is-playing');
        if (elements.badge) {
          elements.badge.textContent = 'LAST LISTENED';
          elements.badge.classList.remove('badge-live');
        }
        if (elements.eq) elements.eq.classList.remove('is-active');
        if (elements.led) elements.led.classList.remove('is-live');
        if (elements.timeLabel) elements.timeLabel.textContent = 'LISTENED //';
        if (elements.time) elements.time.textContent = formatRelativeTime(track.timestamp);
      }

      updateProfileLink();
      hasValidTrack = true;
      standbyGuard.recordSuccess();
    } catch (err) {
      console.debug('ListenBrainz track fetch failed:', err);
      handleTrackFailure();
    } finally {
      inFlightTrack = false;
      lastFetchTime = Date.now();
    }
  };

  const renderTelemetry = (data) => {
    if (!data) return;
    if (elements.monthlyListensVal && data.monthlyListensTotal != null) {
      elements.monthlyListensVal.textContent = Number(data.monthlyListensTotal).toLocaleString('en-US');
    }
    if (elements.monthlyArtistsVal && data.totalUniqueArtists != null) {
      elements.monthlyArtistsVal.textContent = Number(data.totalUniqueArtists).toLocaleString('en-US');
    }
    if (elements.topArtistsList) {
      const artists = Array.isArray(data.artists) ? data.artists : [];
      if (artists.length > 0) {
        elements.topArtistsList.innerHTML = artists.slice(0, 5).map((art, idx) => `
          <div class="lb-rank-item">
            <span class="lb-rank-num">#0${idx + 1}</span>
            <a href="${esc(sanitizeUrl(art.url))}" target="_blank" rel="noopener noreferrer" class="lb-rank-name">${esc(art.name)}</a>
            <span class="lb-rank-count">${Number(art.listenCount || 0).toLocaleString('en-US')} LISTENS</span>
          </div>
        `).join('');
      } else {
        elements.topArtistsList.innerHTML = '<div class="lb-rank-item"><span class="lb-rank-num">--</span><span class="lb-rank-name">NO ARCHIVE DATA</span><span class="lb-rank-count">0 LISTENS</span></div>';
      }
    }

    if (elements.monthlyTracksVal && data.totalUniqueTracks != null) {
      elements.monthlyTracksVal.textContent = Number(data.totalUniqueTracks).toLocaleString('en-US');
    }
    if (elements.topTracksList) {
      const tracks = Array.isArray(data.tracks) ? data.tracks : [];
      if (tracks.length > 0) {
        elements.topTracksList.innerHTML = tracks.slice(0, 5).map((trk, idx) => `
          <div class="lb-rank-item">
            <span class="lb-rank-num">#0${idx + 1}</span>
            <a href="${esc(sanitizeUrl(trk.url))}" target="_blank" rel="noopener noreferrer" class="lb-rank-name" title="${esc(trk.name)}">${esc(trk.name)}</a>
            <span class="lb-rank-count">${Number(trk.listenCount || 0).toLocaleString('en-US')} LISTENS</span>
          </div>
        `).join('');
      } else {
        elements.topTracksList.innerHTML = '<div class="lb-rank-item"><span class="lb-rank-num">--</span><span class="lb-rank-name">NO ARCHIVE DATA</span><span class="lb-rank-count">0 LISTENS</span></div>';
      }
    }
  };

  const fetchStatsWithMonthFallback = async (endpoint, extraQuery = '') => {
    const opts = () => ({ signal: AbortSignal.timeout(5000), priority: 'low' });
    const first = await safeFetchJson(
      `${API_BASE}/stats/user/${encUser}/${endpoint}?range=this_month${extraQuery}`,
      opts()
    );
    applyRateLimit(first);
    if (first.status === 204) {
      const fallback = await safeFetchJson(
        `${API_BASE}/stats/user/${encUser}/${endpoint}?range=month${extraQuery}`,
        opts()
      );
      applyRateLimit(fallback);
      return fallback;
    }
    return first;
  };

  const fetchMonthlyTelemetry = async () => {
    const cacheKey = `dex_lb_telemetry_${username}`;
    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed && typeof parsed.timestamp === 'number' && (Date.now() - parsed.timestamp < 3600000) && parsed.data) {
          renderTelemetry(parsed.data);
          return;
        }
      }
    } catch (err) {
      console.debug('sessionStorage telemetry read skipped:', err);
    }

    try {
      const [artistsRes, tracksRes, activityRes] = await Promise.allSettled([
        fetchStatsWithMonthFallback('artists', '&count=5'),
        fetchStatsWithMonthFallback('recordings', '&count=5'),
        fetchStatsWithMonthFallback('listening-activity')
      ]);

      const telemetryData = {
        monthlyListensTotal: null,
        artists: [],
        totalUniqueArtists: null,
        tracks: [],
        totalUniqueTracks: null
      };

      let hasAnyTelemetry = false;

      if (artistsRes.status === 'fulfilled' && artistsRes.value.ok && artistsRes.value.data?.payload) {
        const payload = artistsRes.value.data.payload;
        const list = Array.isArray(payload.artists) ? payload.artists : [];
        telemetryData.artists = list.map((art) => {
          const mbid = Array.isArray(art.artist_mbids) && typeof art.artist_mbids[0] === 'string'
            ? art.artist_mbids[0].trim()
            : '';
          return {
            name: art.artist_name || 'UNKNOWN ARTIST',
            listenCount: art.listen_count || 0,
            url: UUID_RE.test(mbid) ? `https://musicbrainz.org/artist/${mbid}` : statsUrl
          };
        });
        telemetryData.totalUniqueArtists = payload.total_artist_count ?? list.length;
        hasAnyTelemetry = true;
      }

      if (tracksRes.status === 'fulfilled' && tracksRes.value.ok && tracksRes.value.data?.payload) {
        const payload = tracksRes.value.data.payload;
        const list = Array.isArray(payload.recordings) ? payload.recordings : [];
        telemetryData.tracks = list.map((rec) => {
          const mbid = typeof rec.recording_mbid === 'string' ? rec.recording_mbid.trim() : '';
          return {
            name: rec.track_name || 'UNKNOWN TRACK',
            listenCount: rec.listen_count || 0,
            url: UUID_RE.test(mbid) ? `https://musicbrainz.org/recording/${mbid}` : statsUrl
          };
        });
        telemetryData.totalUniqueTracks = payload.total_recording_count ?? list.length;
        hasAnyTelemetry = true;
      }

      if (activityRes.status === 'fulfilled' && activityRes.value.ok && activityRes.value.data?.payload) {
        const sum = sumLast30DaysActivity(activityRes.value.data.payload.listening_activity);
        if (sum != null) {
          telemetryData.monthlyListensTotal = sum;
          hasAnyTelemetry = true;
        }
      }

      if (hasAnyTelemetry) {
        renderTelemetry(telemetryData);
        try {
          sessionStorage.setItem(cacheKey, JSON.stringify({
            timestamp: Date.now(),
            data: telemetryData
          }));
        } catch (storageErr) {
          console.debug('sessionStorage telemetry write skipped:', storageErr);
        }
      } else {
        setTelemetryStandby();
      }
    } catch (err) {
      console.warn('ListenBrainz telemetry unavailable:', err);
      setTelemetryStandby();
    }
  };

  await fetchTrack();
  fetchMonthlyTelemetry();

  if (elements.stage) {
    elements.stage.onclick = () => {
      const rawHref = elements.trackLink?.getAttribute('href');
      const url = (rawHref && rawHref !== '#') ? elements.trackLink.href : profileUrl;
      const safe = sanitizeUrl(url);
      if (safe !== '#') {
        window.open(safe, '_blank', 'noopener,noreferrer');
      }
    };
  }

  if (typeof window !== 'undefined' && !window.__lbOfflineBound) {
    window.__lbOfflineBound = true;
    window.addEventListener('offline', setStandby);
  }

  if (typeof window !== 'undefined' && !window.__lbPollingStarted) {
    window.__lbPollingStarted = true;
    setInterval(() => {
      if (document.visibilityState === 'visible') fetchTrack();
    }, 30000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        if (now - lastFetchTime >= 15000) {
          fetchTrack();
        }
      }
    });
  }
}
