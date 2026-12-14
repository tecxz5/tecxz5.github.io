import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createServer } from 'vite';

let browser, server;

before(async () => {
  server = await createServer({ server: { host: '127.0.0.1', port: 5173, hmr: false } });
  await server.listen();
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await server?.close();
});

const history = {
  listened_at: Math.floor(Date.now() / 1000) - 3600,
  track_metadata: {
    track_name: 'Trophy', artist_name: 'Charli xcx', release_name: 'Vroom Vroom EP',
    additional_info: { spotify_id: 'https://open.spotify.com/track/3LcH7UHXAstKd0qUDdlRQa' },
    mbid_mapping: { caa_release_mbid: '8d8e51b5-7d45-43bb-a045-d26cab2b950d', caa_id: 17874441474 },
  },
};

async function openWidget(t, responses, hash = '', options = {}) {
  const page = await browser.newPage({ locale: 'ru-RU', viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  const requests = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1') return route.continue();
    if (route.request().resourceType() === 'image' && options.handleImage) {
      return options.handleImage(route, url);
    }
    if (route.request().resourceType() !== 'fetch') return route.abort();
    requests.push(url.hostname + url.pathname);
    if (url.href === 'https://api.stats.fm/api/v1/users/big_fish_theory/streams/current') {
      if (responses.current === undefined) return route.abort();
      return route.fulfill({ json: { item: responses.current } });
    }
    if (url.href === 'https://api.listenbrainz.org/1/user/tecxz5/playing-now') {
      if (!responses.playing) return route.abort();
      return route.fulfill({ json: { payload: { playing_now: true, listens: responses.playing } } });
    }
    if (url.href === 'https://api.listenbrainz.org/1/user/tecxz5/listens?count=1') {
      if (!responses.recent) return route.abort();
      return route.fulfill({ json: { payload: { listens: responses.recent } } });
    }
    return route.abort();
  });
  await page.goto(server.resolvedUrls.local[0] + hash);
  const card = page.locator('#music-card');
  await page.waitForFunction(() => document.getElementById('music-track').title, null, { timeout: 5000 });
  return { page, card, requests };
}

test('На паузе виден последний трек ListenBrainz с обложкой и временем', async t => {
  const { page, card, requests } = await openWidget(t, { current: null, playing: [], recent: [history] });
  assert.equal(await card.locator('#music-track').textContent(), 'Trophy');
  assert.equal(await card.locator('#music-track').getAttribute('href'), 'https://song.link/s/3LcH7UHXAstKd0qUDdlRQa');
  assert.equal(await card.locator('#music-artist').textContent(), 'Charli xcx');
  assert.equal(await card.locator('#music-status-label').textContent(), 'был в сети: 1 ч назад');
  assert.equal(await card.locator('img').getAttribute('src'), 'https://coverartarchive.org/release/8d8e51b5-7d45-43bb-a045-d26cab2b950d/17874441474-250.jpg');
  assert.equal(await card.locator('.music-link').getAttribute('href'), 'https://listenbrainz.org/user/tecxz5/');
  assert.ok(requests.every(url => url.startsWith('api.listenbrainz.org/') || url.endsWith('/streams/current')));
  assert.equal(await card.locator('.music-body').evaluate(el => getComputedStyle(el).gap), '12px');
  await page.locator('#lang-switch-btn').evaluate(button => button.click());
  assert.equal(await card.locator('#music-status-label').textContent(), 'last active: 1h ago');
  assert.equal(await card.locator('.music-link span').first().textContent(), 'ListenBrainz profile');
});

test('После сбоя обоих сервисов карточка восстанавливается из истории ListenBrainz', async t => {
  const responses = {};
  const { page, card } = await openWidget(t, responses);
  assert.match(await card.getAttribute('class'), /is-unavailable/);
  assert.equal(await card.locator('#music-track').getAttribute('href'), null);
  responses.recent = [history];
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForSelector('#music-card:not(.is-unavailable)', { state: 'attached', timeout: 3000 });
  assert.equal(await card.locator('#music-track').textContent(), 'Trophy');
  assert.doesNotMatch(await card.getAttribute('class'), /is-playing/);
});

test('После паузы старая история не вытесняет только что игравший трек stats.fm', async t => {
  const responses = { current: { isPlaying: true, track: {
    name: 'WEIRD', artists: [{ name: 'matt proxy' }, { name: 'never goodbye' }],
    albums: [{ name: 'WEIRD/33' }], externalIds: { spotify: ['7eLF4AIifyF4Ao5YREY2jm'] },
  } } };
  const { page, card, requests } = await openWidget(t, responses);
  assert.equal(await card.locator('#music-artist').textContent(), 'matt proxy, never goodbye');
  assert.equal(await card.locator('#music-track').getAttribute('href'), 'https://song.link/s/7eLF4AIifyF4Ao5YREY2jm');
  assert.ok(requests.includes('api.listenbrainz.org/1/user/tecxz5/playing-now'));
  assert.ok(requests.every(url => !url.includes('/streams/recent')));
  Object.assign(responses, { current: null, recent: [history] });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForSelector('#music-card:not(.is-playing)', { state: 'attached', timeout: 3000 });
  assert.equal(await card.locator('#music-track').textContent(), 'WEIRD');
  assert.doesNotMatch(await card.getAttribute('class'), /is-unavailable/);
});

test('Без stats.fm текущий трек ListenBrainz важнее истории', async t => {
  const playing = [{ track_metadata: {
    track_name: 'I Wanna Be Honest', artist_name: 'PureSnow', release_name: 'Beverly',
    additional_info: { spotify_id: 'https://open.spotify.com/track/5anhQfzFw43g2yHDJ8tk8m' },
  } }];
  const { card } = await openWidget(t, { playing, recent: [history] });
  assert.match(await card.getAttribute('class'), /is-playing/);
  assert.equal(await card.locator('#music-track').textContent(), 'I Wanna Be Honest');
  assert.equal(await card.locator('#music-track').getAttribute('href'), 'https://song.link/s/5anhQfzFw43g2yHDJ8tk8m');
  assert.equal(await card.locator('img').getAttribute('src'), null);
});

test('stats.fm задаёт трек, ListenBrainz уточняет главного исполнителя только при совпадении', async t => {
  const current = { isPlaying: true, track: {
    name: 'KIDS', artists: [{ name: '4TUNAT' }, { name: 'Internet Girl' }, { name: 'Godly the Ruler' }],
    externalIds: { spotify: ['0yeVWKBmgZ159fzoIPGpJr'] },
  } };
  const responses = { current, playing: [{ track_metadata: { track_name: 'Другая песня', artist_name: 'Internet Girl' } }] };
  const { page, card } = await openWidget(t, responses);
  await page.waitForLoadState('networkidle');
  assert.equal(await card.locator('#music-track').textContent(), 'KIDS');
  assert.equal(await card.locator('#music-artist').getAttribute('title'), '4TUNAT, Internet Girl, Godly the Ruler');
  responses.playing = [{ track_metadata: {
    track_name: 'KIDS', artist_name: 'Internet Girl, 4TUNAT, Godly the Ruler',
    additional_info: {
      artist_names: ['Internet Girl', '4TUNAT', 'Godly the Ruler'],
      spotify_id: 'https://open.spotify.com/track/0yeVWKBmgZ159fzoIPGpJr',
    },
  } }];
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => document.getElementById('music-artist').title.startsWith('Internet Girl,'), null, { timeout: 3000 });
  assert.equal(await card.locator('#music-artist').getAttribute('title'), 'Internet Girl, 4TUNAT, Godly the Ruler');
});

// Останавливаем обе анимации на одном кадре, не привязываясь к частоте экрана.
async function transitionFrame(page, title, fraction) {
  return page.waitForFunction(({ title, fraction }) => {
    const cover = document.querySelector('.music-cover');
    const info = document.querySelector('.music-info');
    const track = document.getElementById('music-track');
    const animations = [...cover.getAnimations(), ...info.getAnimations()];
    if (track.title !== title || animations.length !== 2) return false;
    for (const animation of animations) {
      animation.pause();
      animation.currentTime = animation.effect.getTiming().duration * fraction;
    }
    const matrix = new DOMMatrix(getComputedStyle(cover).transform);
    const text = getComputedStyle(info);
    return {
      turn: matrix.m13, width: cover.getBoundingClientRect().width,
      blur: parseFloat(text.filter.slice(5)), opacity: Number(text.opacity),
      artist: document.getElementById('music-artist').textContent,
      album: document.getElementById('music-album').textContent,
      href: track.href, image: document.getElementById('music-cover-img').src,
    };
  }, { title, fraction }, { timeout: 3000 }).then(handle => handle.jsonValue());
}

test('Обложка переворачивается справа налево, а текст уходит в размытие и проявляется с новым треком', async t => {
  const responses = { current: null, playing: [], recent: [history] };
  const { page, card } = await openWidget(t, responses, '#about');
  await page.waitForSelector('#loader', { state: 'detached' });
  const body = card.locator('.music-body');
  const initialBox = await body.boundingBox();
  const image = 'https://i.scdn.co/image/ab67616d0000b2739381559182855f08996018ee';
  responses.current = { isPlaying: true, track: {
    name: 'nice', artists: [{ name: '2hollis' }], albums: [{ name: 'star', image }],
    externalIds: { spotify: ['5QD9PUqyVz8syPaZL4HAbB'] },
  } };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const outgoing = await transitionFrame(page, 'Trophy', 0.7);
  assert.match(outgoing.image, /coverartarchive/);
  assert.equal(outgoing.artist, 'Charli xcx');
  assert.ok(outgoing.blur > 1 && outgoing.opacity < 1 && outgoing.opacity > 0);
  const edge = await transitionFrame(page, 'Trophy', 0.99);
  assert.ok(edge.width < 5 && edge.blur > outgoing.blur && edge.opacity < 0.05);
  await body.evaluate(el => el.getAnimations({ subtree: true }).forEach(a => a.finish()));
  const incoming = await transitionFrame(page, 'nice', 0.2);
  assert.ok(outgoing.turn < 0 && incoming.turn > 0, 'Обложка должна переворачиваться справа налево');
  assert.ok(incoming.blur > 1 && incoming.opacity > 0 && incoming.opacity < 1);
  assert.equal(incoming.artist, '2hollis');
  assert.equal(incoming.album, 'star');
  assert.equal(incoming.href, 'https://song.link/s/5QD9PUqyVz8syPaZL4HAbB');
  assert.equal(incoming.image, image);
  assert.deepEqual(await body.boundingBox(), initialBox);
  await body.evaluate(el => el.getAnimations({ subtree: true }).forEach(a => a.play()));
  await page.waitForFunction(() => !document.querySelector('.music-body').getAnimations({ subtree: true }).length);
  assert.equal(await card.locator('.music-cover').evaluate(el => getComputedStyle(el).transform), 'none');
  assert.equal(await card.locator('.music-info').evaluate(el => getComputedStyle(el).filter), 'none');
  assert.equal(await card.locator('.music-info').evaluate(el => getComputedStyle(el).opacity), '1');
});

test('Ждёт загрузки новой обложки перед переходом', async t => {
  let releaseCover;
  const coverReleased = new Promise(resolve => { releaseCover = resolve; });
  const image = 'https://i.scdn.co/image/wait-for-cover';
  const responses = { current: null, playing: [], recent: [history] };
  const { page, card } = await openWidget(t, responses, '#about', {
    handleImage: async (route, url) => {
      if (url.href !== image) return route.abort();
      await coverReleased;
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#cedb1a"/></svg>',
      });
    },
  });
  await page.waitForSelector('#loader', { state: 'detached' });
  responses.current = { isPlaying: true, track: {
    name: 'nice', artists: [{ name: '2hollis' }], albums: [{ name: 'star', image }],
    externalIds: { spotify: ['5QD9PUqyVz8syPaZL4HAbB'] },
  } };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForRequest(image);
  await page.waitForTimeout(260);
  assert.equal(await card.locator('#music-track').getAttribute('title'), 'Trophy');
  assert.equal(await card.locator('.music-body').evaluate(el => el.getAnimations({ subtree: true }).length), 0);
  releaseCover();
  await page.waitForFunction(() => document.getElementById('music-track').title === 'nice', null, { timeout: 3000 });
  assert.ok(await card.locator('#music-cover-img').evaluate(el => el.naturalWidth > 0));
});

test('Не запускает переход, если reduced motion включили во время загрузки обложки', async t => {
  let releaseCover;
  const coverReleased = new Promise(resolve => { releaseCover = resolve; });
  const image = 'https://i.scdn.co/image/reduced-motion-during-preload';
  const responses = { current: null, playing: [], recent: [history] };
  const { page, card } = await openWidget(t, responses, '#about', {
    handleImage: async (route, url) => {
      if (url.href !== image) return route.abort();
      await coverReleased;
      return route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="#cedb1a"/></svg>',
      });
    },
  });
  await page.waitForSelector('#loader', { state: 'detached' });
  responses.current = { isPlaying: true, track: {
    name: 'nice', artists: [{ name: '2hollis' }], albums: [{ name: 'star', image }],
    externalIds: { spotify: ['5QD9PUqyVz8syPaZL4HAbB'] },
  } };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForRequest(image);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    window.musicAnimationCount = 0;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      window.musicAnimationCount += 1;
      return animate.apply(this, args);
    };
  });
  releaseCover();
  await page.waitForFunction(() => document.getElementById('music-track').title === 'nice', null, { timeout: 3000 });
  assert.equal(await page.evaluate(() => window.musicAnimationCount), 0);
  assert.equal(await card.locator('.music-body').evaluate(el => el.getAnimations({ subtree: true }).length), 0);
  assert.equal(await card.locator('.music-cover').evaluate(el => getComputedStyle(el).transform), 'none');
  assert.equal(await card.locator('.music-info').evaluate(el => getComputedStyle(el).filter), 'none');
});

test('Показывается последний трек после нескольких обновлений во время перехода', async t => {
  const responses = { current: null, playing: [], recent: [history] };
  const { page, card } = await openWidget(t, responses, '#about');
  await page.waitForSelector('#loader', { state: 'detached' });
  const live = (name, artist, spotify, image) => ({ isPlaying: true, track: {
    name, artists: [{ name: artist }], albums: [{ name: `${name} album`, image }],
    externalIds: { spotify: [spotify] },
  } });
  responses.current = live('middle', 'Middle artist', 'middleSpotifyID', 'https://i.scdn.co/image/middle');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => document.querySelector('.music-cover').getAnimations().length, null, { timeout: 2500 });
  const target = live('latest', 'Latest artist', 'latestSpotifyID', 'https://i.scdn.co/image/latest');
  responses.current = target;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => document.getElementById('music-track').title === 'latest', null, { timeout: 3000 });
  await page.waitForFunction(() => !document.querySelector('.music-body').getAnimations({ subtree: true }).length, null, { timeout: 2000 });
  assert.equal(await card.locator('#music-artist').getAttribute('title'), 'Latest artist');
  assert.equal(await card.locator('#music-album').getAttribute('title'), 'latest album');
  assert.equal(await card.locator('#music-track').getAttribute('href'), 'https://song.link/s/latestSpotifyID');
  assert.equal(await card.locator('#music-cover-img').getAttribute('src'), target.track.albums[0].image);
  assert.doesNotMatch(await card.locator('#music-track').getAttribute('title'), /middle/);
});

test('Соблюдает reduced motion при смене трека', async t => {
  const responses = { current: null, playing: [], recent: [history] };
  const { page, card } = await openWidget(t, responses, '#about');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForSelector('#loader', { state: 'detached' });
  responses.current = { isPlaying: true, track: {
    name: 'nice', artists: [{ name: '2hollis' }], albums: [{ name: 'star' }],
    externalIds: { spotify: ['5QD9PUqyVz8syPaZL4HAbB'] },
  } };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => document.getElementById('music-track').title === 'nice', null, { timeout: 1200 });
  assert.equal(await card.locator('.music-body').evaluate(el => el.getAnimations({ subtree: true }).length), 0);
});
