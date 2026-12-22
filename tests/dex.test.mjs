// Requires Node.js >= 22.12 (native ESM syntax detection without package.json).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// Load src/utils.js as an ES module via data URL so Node runs it without needing package.json
const utilsSource = fs.readFileSync(path.join(rootDir, 'src/utils.js'), 'utf8');
const utilsModuleUrl = `data:text/javascript;base64,${Buffer.from(utilsSource).toString('base64')}`;
const { encodeAssetPath, esc, sanitizeUrl, sortItemsByDate } = await import(utilsModuleUrl);

test('sanitizeUrl blocks dangerous XSS protocols and preserves valid http/https/mailto URLs', () => {
  assert.equal(sanitizeUrl('javascript:alert(1)'), '#');
  assert.equal(sanitizeUrl('  javascript:alert(document.cookie)  '), '#');
  assert.equal(sanitizeUrl('data:text/html,<script>alert(1)</script>'), '#');
  assert.equal(sanitizeUrl('vbscript:msgbox(1)'), '#');
  assert.equal(sanitizeUrl('mailto:x"><img src=x onerror=alert(1)>'), '#');
  assert.equal(sanitizeUrl(''), '#');
  assert.equal(sanitizeUrl(null), '#');
  assert.equal(sanitizeUrl('https://github.com/afif25fradana'), 'https://github.com/afif25fradana');
  assert.equal(sanitizeUrl('mailto:user@example.com'), 'mailto:user@example.com');
});

test('esc escapes all five HTML special characters and handles nullish inputs', () => {
  assert.equal(esc('<script src="x">&\'</script>'), '&lt;script src=&quot;x&quot;&gt;&amp;&#039;&lt;/script&gt;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
});

test('encodeAssetPath encodes special characters per path segment while keeping slashes', () => {
  assert.equal(
    encodeAssetPath('Asset/Music/Papparazi(Dubstep)-Alximo.webp'),
    'Asset/Music/Papparazi(Dubstep)-Alximo.webp'
  );
  assert.equal(encodeAssetPath('Asset/Games/My Game #1.webp'), 'Asset/Games/My%20Game%20%231.webp');
  assert.equal(encodeAssetPath(''), '');
});

test('sortItemsByDate sorts deterministically and pins missing/invalid dates to the bottom in both directions', () => {
  const sample = [
    { title: 'NoDate', dateAdded: '' },
    { title: 'Old', dateAdded: '2026-01-19' },
    { title: 'Invalid', dateAdded: 'not-a-date' },
    { title: 'New', dateAdded: '2026-10-25' }
  ];

  const desc = sortItemsByDate(sample, 'desc');
  assert.deepEqual(desc.map(i => i.title), ['New', 'Old', 'NoDate', 'Invalid']);

  const asc = sortItemsByDate(sample, 'asc');
  assert.deepEqual(asc.map(i => i.title), ['Old', 'New', 'NoDate', 'Invalid']);
});

test('data.json schema and asset existence on disk', () => {
  const raw = fs.readFileSync(path.join(rootDir, 'data.json'), 'utf8');
  const data = JSON.parse(raw);

  assert.ok(data.profile && typeof data.profile.name === 'string');
  assert.ok(Array.isArray(data.categories) && data.categories.length === 4);
  assert.ok(data.listenbrainz && data.listenbrainz.username === 'Fradana', 'data.json must configure listenbrainz.username as Fradana');
  assert.equal(data.lastfm, undefined, 'data.json must not retain legacy lastfm config');
  assert.ok(
    (data.profile.links || []).some(l => l.label === 'ListenBrainz' && l.url === 'https://listenbrainz.org/user/Fradana/'),
    'data.json profile.links must include ListenBrainz profile link'
  );

  // Verify every referenced image exists on disk and schema fields are valid
  if (data.profile.heroImage) {
    assert.ok(fs.existsSync(path.join(rootDir, data.profile.heroImage)), `Missing heroImage: ${data.profile.heroImage}`);
  }
  for (const link of data.profile.links || []) {
    assert.notEqual(sanitizeUrl(link.url), '#', `Invalid profile link URL: ${link.url}`);
  }
  for (const social of data.socials || []) {
    assert.notEqual(sanitizeUrl(social.url), '#', `Invalid social URL: ${social.url}`);
  }
  const isoDateRe = /^\d{4}-\d{2}-\d{2}$/;
  let totalItems = 0;
  for (const cat of data.categories) {
    for (const item of cat.items || []) {
      totalItems++;
      assert.equal(typeof item.title, 'string', 'Item title must be a string');
      assert.ok(item.title.trim().length > 0, 'Item title must not be empty');
      if (item.dateAdded) {
        assert.match(item.dateAdded, isoDateRe, `Invalid ISO dateAdded on ${item.title}: ${item.dateAdded}`);
      }
      if (item.image) {
        assert.ok(fs.existsSync(path.join(rootDir, item.image)), `Missing item asset: ${item.image}`);
      }
    }
  }
  assert.ok(totalItems > 0, 'data.json should contain at least one catalog item');
});

test('data.json profile.operators schema, videoReady, video and poster integrity on disk', () => {
  const raw = fs.readFileSync(path.join(rootDir, 'data.json'), 'utf8');
  const data = JSON.parse(raw);

  assert.ok(data.profile?.operators && typeof data.profile.operators === 'object', 'profile.operators must be an object');
  assert.ok(data.profile.operators.wisadel, 'profile.operators must contain wisadel');
  assert.ok(data.profile.operators.shu, 'profile.operators must contain shu');

  const requiredFields = ['id', 'displayName', 'code', 'tagline', 'quote', 'video', 'poster', 'alt'];
  const operators = data.profile.operators;

  for (const [key, op] of Object.entries(operators)) {
    assert.ok(op && typeof op === 'object', `operator ${key} must be an object`);
    for (const field of requiredFields) {
      assert.equal(typeof op[field], 'string', `operator ${key}.${field} must be a string`);
      assert.ok(op[field].length > 0, `operator ${key}.${field} must not be empty`);
    }

    assert.equal(op.videoReady, true, `operator ${key}.videoReady must be true`);

    assert.ok(op.video.endsWith('.webm'), `operator ${key}.video must be a .webm file`);
    const videoPath = path.join(rootDir, op.video);
    assert.ok(fs.existsSync(videoPath), `Missing video asset for operator ${key}: ${op.video}`);
    assert.ok(fs.statSync(videoPath).size > 1024, `video asset for operator ${key} must be > 1KB`);

    assert.ok(op.poster.endsWith('.webp'), `operator ${key}.poster must be a .webp file`);
    const posterPath = path.join(rootDir, op.poster);
    assert.ok(fs.existsSync(posterPath), `Missing poster asset for operator ${key}: ${op.poster}`);
    assert.ok(fs.statSync(posterPath).size > 1024, `poster asset for operator ${key} must be > 1KB`);
  }

  const posterPaths = Object.values(operators).map(op => op.poster);
  const distinctPosters = new Set(posterPaths);
  assert.equal(
    distinctPosters.size,
    Object.keys(operators).length,
    'Each operator must have a distinct poster asset'
  );
});

test('modularized stylesheets exist, are non-empty, and contain zero @import rules', () => {
  const modularStylesheets = [
    'src/styles/tokens.css',
    'src/styles/base.css',
    'src/styles/sections.css'
  ];

  for (const relPath of modularStylesheets) {
    const fullPath = path.join(rootDir, relPath);
    assert.ok(fs.existsSync(fullPath), `Stylesheet must exist: ${relPath}`);
    const stat = fs.statSync(fullPath);
    assert.ok(stat.size > 0, `Stylesheet must not be empty: ${relPath}`);

    const content = fs.readFileSync(fullPath, 'utf8');
    assert.doesNotMatch(
      content,
      /@import\b/,
      `Stylesheet ${relPath} must not contain @import rules to avoid loading waterfalls`
    );
  }
});

test('legacy monolithic stylesheet src/style.css does not exist on disk', () => {
  const legacyPath = path.join(rootDir, 'src/style.css');
  assert.equal(
    fs.existsSync(legacyPath),
    false,
    'legacy src/style.css must not exist on disk'
  );
});

test('index.html platform meta tags and head bootstrap operator synchronization', () => {
  const htmlPath = path.join(rootDir, 'index.html');
  assert.ok(fs.existsSync(htmlPath), 'index.html must exist');
  const html = fs.readFileSync(htmlPath, 'utf8');

  assert.match(
    html,
    /<meta\s+name=["']theme-color["']\s+content=["'][^"']+["']\s*\/?>/i,
    'index.html must declare a theme-color meta tag'
  );
  assert.match(
    html,
    /<meta\s+name=["']color-scheme["']\s+content=["'][^"']+["']\s*\/?>/i,
    'index.html must declare a color-scheme meta tag'
  );

  const headMatch = html.match(/<head>([\s\S]*?)<\/head>/i);
  assert.ok(headMatch, 'index.html must contain a <head> element');
  const head = headMatch[1];

  assert.match(head, /localStorage\.getItem\(['"]media-dex-operator['"]\)/, 'Bootstrap script must read media-dex-operator');
  assert.match(head, /setAttribute\(['"]data-operator['"]/, 'Bootstrap script must set data-operator attribute');
  assert.match(head, /querySelector\(['"]meta\[name=["']theme-color["']\]['"]\)/, 'Bootstrap script must query theme-color meta');
  assert.match(head, /querySelector\(['"]meta\[name=["']color-scheme["']\]['"]\)/, 'Bootstrap script must query color-scheme meta');

  assert.match(head, /#090A0D/i, 'Bootstrap script must define Wisadel dark theme-color (#090A0D)');
  assert.match(head, /#F5F2EB/i, 'Bootstrap script must define Shu light theme-color (#F5F2EB)');
  assert.match(head, /'dark'|"dark"/, 'Bootstrap script must define dark color-scheme');
  assert.match(head, /'light'|"light"/, 'Bootstrap script must define light color-scheme');
});

test('NAV_LINKS contains exactly 4 navigation items and prunes About / #dex-overview', async () => {
  const uiSource = fs.readFileSync(path.join(rootDir, 'src/ui.js'), 'utf8');
  const navLinksMatch = uiSource.match(/export\s+const\s+NAV_LINKS\s*=\s*\[[\s\S]*?\];/);
  assert.ok(navLinksMatch, 'NAV_LINKS declaration must exist in src/ui.js');
  const mod = await import(`data:text/javascript;base64,${Buffer.from(navLinksMatch[0]).toString('base64')}`);
  const { NAV_LINKS } = mod;

  assert.equal(NAV_LINKS.length, 4, 'NAV_LINKS must contain exactly 4 navigation entries');
  const labels = NAV_LINKS.map(l => l.label);
  const hrefs = NAV_LINKS.map(l => l.href);

  assert.ok(labels.includes('Home'), 'NAV_LINKS must include Home');
  assert.ok(labels.includes('ListenBrainz'), 'NAV_LINKS must include ListenBrainz');
  assert.ok(hrefs.includes('#listenbrainz-section'), 'NAV_LINKS must include #listenbrainz-section');
  assert.ok(labels.includes('Collection'), 'NAV_LINKS must include Collection');
  assert.ok(labels.includes('Recently Added'), 'NAV_LINKS must include Recently Added');

  assert.ok(!labels.includes('Last.fm'), 'NAV_LINKS must not contain Last.fm');
  assert.ok(!hrefs.includes('#lastfm-section'), 'NAV_LINKS must not contain #lastfm-section');
  assert.ok(!labels.includes('About'), 'NAV_LINKS must not contain About');
  assert.ok(!hrefs.includes('#dex-overview'), 'NAV_LINKS must not contain #dex-overview');
});

test('resolveAvatarUrl allows safe http(s) and relative asset paths while blocking protocol-relative and unsafe schemes', async () => {
  const modalModule = await import('../src/modal.js');
  assert.equal(typeof modalModule.openProfileModal, 'function', 'openProfileModal must be exported from src/modal.js');
  assert.equal(typeof modalModule.resolveAvatarUrl, 'function', 'resolveAvatarUrl must be exported from src/modal.js');

  assert.equal(modalModule.resolveAvatarUrl('Asset/Profile/wisadel-poster.webp'), 'Asset/Profile/wisadel-poster.webp');
  assert.equal(modalModule.resolveAvatarUrl('Asset/Profile/My Avatar #1.webp'), 'Asset/Profile/My%20Avatar%20%231.webp');
  assert.equal(modalModule.resolveAvatarUrl('https://github.com/afif25fradana.png'), 'https://github.com/afif25fradana.png');
  assert.equal(modalModule.resolveAvatarUrl('//evil.test/avatar.png'), '#');
  assert.equal(modalModule.resolveAvatarUrl('javascript:alert(1)'), '#');
  assert.equal(modalModule.resolveAvatarUrl('data:image/svg+xml,<svg/>'), '#');
  assert.equal(modalModule.resolveAvatarUrl(''), 'Asset/Profile/wisadel-poster.webp');
});

test('src JS modules contain zero unescaped sanitizeUrl href sinks and zero inline event handler attributes', () => {
  const srcDir = path.join(rootDir, 'src');
  const collectJs = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...collectJs(full));
      else if (entry.name.endsWith('.js')) out.push(full);
    }
    return out;
  };

  for (const file of collectJs(srcDir)) {
    const content = fs.readFileSync(file, 'utf8');
    const rel = path.relative(rootDir, file);
    assert.doesNotMatch(
      content,
      /href="\$\{sanitizeUrl\(/,
      `${rel} must wrap sanitizeUrl() in esc() inside HTML attribute templates`
    );
    assert.doesNotMatch(
      content,
      /\son(?:error|load|click|keydown|keyup|mouseover|focus)\s*=\s*["']/i,
      `${rel} must not emit inline HTML event handler attributes`
    );
  }
});

test('sections.css restores Light DOM card reveal rules and reduced-motion overrides', () => {
  const css = fs.readFileSync(path.join(rootDir, 'src/styles/sections.css'), 'utf8');
  assert.match(css, /dex-card\.card-will-animate\b/, 'sections.css must define Light DOM dex-card.card-will-animate');
  assert.match(css, /dex-card\.card-visible\b/, 'sections.css must define Light DOM dex-card.card-visible');
  assert.match(css, /dex-card\.card-ready\b/, 'sections.css must define Light DOM dex-card.card-ready');

  const rmIdx = css.indexOf('@media (prefers-reduced-motion: reduce)');
  assert.ok(rmIdx !== -1, 'sections.css must define @media (prefers-reduced-motion: reduce)');
  const rmBlock = css.slice(rmIdx);
  assert.match(rmBlock, /dex-card\.card-will-animate\b/, 'reduced-motion block must cover dex-card.card-will-animate');
  assert.match(rmBlock, /dex-card\.card-visible\b/, 'reduced-motion block must cover dex-card.card-visible');
  assert.match(rmBlock, /dex-card\.card-ready\b/, 'reduced-motion block must cover dex-card.card-ready');
});

test('index.html places site-footer outside main landmark for contentinfo exposure', () => {
  const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
  const mainCloseIdx = html.indexOf('</main>');
  const footerIdx = html.indexOf('<footer id="site-footer"');
  assert.ok(mainCloseIdx !== -1 && footerIdx !== -1, 'index.html must contain </main> and <footer id="site-footer">');
  assert.ok(footerIdx > mainCloseIdx, '<footer id="site-footer"> must appear after </main>');
});

test('data.json profile contains required bio, currently, location, and avatar fields', () => {
  const raw = fs.readFileSync(path.join(rootDir, 'data.json'), 'utf8');
  const data = JSON.parse(raw);
  const { profile } = data;

  assert.ok(profile, 'profile must exist in data.json');
  assert.equal(typeof profile.avatar, 'string', 'profile.avatar must be a string');
  assert.ok(profile.avatar.trim().length > 0, 'profile.avatar must not be empty');

  assert.equal(typeof profile.bio, 'string', 'profile.bio must be a string');
  assert.ok(profile.bio.trim().length > 0, 'profile.bio must not be empty');

  assert.equal(typeof profile.currently, 'string', 'profile.currently must be a string');
  assert.ok(profile.currently.trim().length > 0, 'profile.currently must not be empty');

  assert.equal(typeof profile.location, 'string', 'profile.location must be a string');
  assert.ok(profile.location.trim().length > 0, 'profile.location must not be empty');
});

test('listenbrainz buildCoverArtUrl validates MBID/caa_id and rejects malformed or XSS inputs', async () => {
  const { buildCoverArtUrl } = await import('../src/listenbrainz.js');
  const validMbid = '123e4567-e89b-12d3-a456-426614174000';

  assert.equal(
    buildCoverArtUrl({ caa_release_mbid: validMbid, caa_id: 987654321 }),
    `https://archive.org/download/mbid-${validMbid}/mbid-${validMbid}-987654321_thumb250.jpg`
  );
  assert.equal(
    buildCoverArtUrl({ caa_release_mbid: validMbid, caa_id: '12345' }),
    `https://archive.org/download/mbid-${validMbid}/mbid-${validMbid}-12345_thumb250.jpg`
  );
  assert.equal(
    buildCoverArtUrl({ caa_release_mbid: validMbid }),
    `https://coverartarchive.org/release/${validMbid}/front-250`
  );
  assert.equal(
    buildCoverArtUrl({ caa_release_mbid: validMbid, caa_id: '123" onerror="alert(1)' }),
    `https://coverartarchive.org/release/${validMbid}/front-250`
  );
  assert.equal(buildCoverArtUrl({ caa_release_mbid: 'not-a-uuid', caa_id: 123 }), '');
  assert.equal(buildCoverArtUrl({ caa_release_mbid: 'javascript:alert(1)', caa_id: 123 }), '');
  assert.equal(buildCoverArtUrl({ caa_release_mbid: '../etc/passwd', caa_id: 123 }), '');
  assert.equal(buildCoverArtUrl(null), '');
  assert.equal(buildCoverArtUrl({}), '');
});

test('listenbrainz parseListenTrack parses playing-now and recent listen payloads', async () => {
  const { parseListenTrack } = await import('../src/listenbrainz.js');
  const recMbid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const relMbid = '11111111-2222-3333-4444-555555555555';

  const nowPlaying = parseListenTrack({
    playing_now: true,
    track_metadata: {
      track_name: 'Radiant',
      artist_name: 'Monster Siren Records',
      release_name: 'Near Light OST',
      mbid_mapping: {
        recording_mbid: recMbid,
        caa_release_mbid: relMbid,
        caa_id: 424242
      }
    }
  }, true, 'Fradana');

  assert.deepEqual(nowPlaying, {
    title: 'Radiant',
    artist: 'Monster Siren Records',
    album: 'Near Light OST',
    url: `https://musicbrainz.org/recording/${recMbid}`,
    timestamp: null,
    isPlaying: true,
    coverUrl: `https://archive.org/download/mbid-${relMbid}/mbid-${relMbid}-424242_thumb250.jpg`
  });

  const recent = parseListenTrack({
    listened_at: 1700000000,
    track_metadata: {
      track_name: 'Operation Blade',
      artist_name: 'Obadiah Brown-Baldwin',
      release_name: '',
      mbid_mapping: {
        recording_mbid: 'invalid-mbid'
      }
    }
  }, false, 'Fradana');

  assert.deepEqual(recent, {
    title: 'Operation Blade',
    artist: 'Obadiah Brown-Baldwin',
    album: '',
    url: 'https://listenbrainz.org/user/Fradana/',
    timestamp: 1700000000,
    isPlaying: false,
    coverUrl: ''
  });
});

test('listenbrainz sumLast30DaysActivity slices dual-month buckets to trailing 30 days', async () => {
  const { sumLast30DaysActivity } = await import('../src/listenbrainz.js');
  const nowSec = 1750000000;
  const day = 86400;
  const buckets = [];
  // 51 daily buckets: 21 older than 30 days (count 10 each), 30 within 30 days (count 3 each)
  for (let i = 50; i >= 0; i--) {
    buckets.push({
      from_ts: nowSec - i * day,
      to_ts: nowSec - (i - 1) * day,
      listen_count: i > 30 ? 10 : 3
    });
  }
  // Exact boundary i === 30 (from_ts === nowSec - 30 * 86400) is included -> 31 buckets * 3 = 93
  assert.equal(sumLast30DaysActivity(buckets, nowSec), 93);
  assert.equal(sumLast30DaysActivity([], nowSec), null);
  assert.equal(sumLast30DaysActivity(null, nowSec), null);
});

test('listenbrainz createStandbyGuard enforces 2-consecutive-failure threshold and recovery', async () => {
  const { createStandbyGuard } = await import('../src/listenbrainz.js');
  const guard = createStandbyGuard(2);

  assert.equal(guard.getCount(), 0);
  // First failure when no valid track exists enters standby immediately
  assert.equal(guard.recordFailure(false), true);
  assert.equal(guard.getCount(), 1);

  guard.recordSuccess();
  assert.equal(guard.getCount(), 0);

  // When a valid track is shown, single transient failure keeps display intact
  assert.equal(guard.recordFailure(true), false);
  assert.equal(guard.getCount(), 1);
  // Second consecutive failure trips standby
  assert.equal(guard.recordFailure(true), true);
  assert.equal(guard.getCount(), 2);

  guard.recordSuccess();
  assert.equal(guard.getCount(), 0);
});

test('listenbrainz safeFetchJson handles 204, 429 rate limits, 200 text/html gateway errors, and valid JSON', async () => {
  const { safeFetchJson } = await import('../src/listenbrainz.js');
  const origFetch = globalThis.fetch;

  try {
    globalThis.fetch = async () => new Response(null, {
      status: 204,
      headers: { 'X-RateLimit-Reset-In': '5' }
    });
    const r204 = await safeFetchJson('https://api.listenbrainz.org/1/stats/user/Fradana/artists');
    assert.equal(r204.ok, true);
    assert.equal(r204.status, 204);
    assert.equal(r204.data, null);

    globalThis.fetch = async () => new Response('Rate limited', {
      status: 429,
      headers: { 'Content-Type': 'text/plain', 'X-RateLimit-Reset-In': '42' }
    });
    const r429 = await safeFetchJson('https://api.listenbrainz.org/1/user/Fradana/playing-now');
    assert.equal(r429.ok, false);
    assert.equal(r429.status, 429);
    assert.equal(r429.data, null);
    assert.equal(r429.rateLimitResetIn, 42);

    globalThis.fetch = async () => new Response('Rate limited', {
      status: 429,
      headers: { 'Content-Type': 'text/plain', 'X-RateLimit-Reset-In': '   ' }
    });
    const r429Blank = await safeFetchJson('https://api.listenbrainz.org/1/user/Fradana/playing-now');
    assert.equal(r429Blank.rateLimitResetIn, null);

    globalThis.fetch = async () => new Response('<html><body>Gateway Error</body></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-MB-Gateway': 'rex' }
    });
    const rHtml = await safeFetchJson('https://api.listenbrainz.org/1/user/Fradana/listens');
    assert.equal(rHtml.ok, false);
    assert.equal(rHtml.status, 200);
    assert.equal(rHtml.data, null);

    globalThis.fetch = async () => new Response('{not valid json', {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
    const rBadJson = await safeFetchJson('https://api.listenbrainz.org/1/user/Fradana/listens');
    assert.equal(rBadJson.ok, false);
    assert.equal(rBadJson.status, 200);
    assert.equal(rBadJson.data, null);

    globalThis.fetch = async () => { throw new TypeError('network down'); };
    const rNetErr = await safeFetchJson('https://api.listenbrainz.org/1/user/Fradana/listens');
    assert.equal(rNetErr.ok, false);
    assert.equal(rNetErr.status, 0);
    assert.equal(rNetErr.data, null);

    globalThis.fetch = async () => new Response(JSON.stringify({ payload: { count: 123 } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
    const rOk = await safeFetchJson('https://api.listenbrainz.org/1/user/Fradana/listen-count');
    assert.equal(rOk.ok, true);
    assert.equal(rOk.status, 200);
    assert.deepEqual(rOk.data, { payload: { count: 123 } });
  } finally {
    globalThis.fetch = origFetch;
  }
});



