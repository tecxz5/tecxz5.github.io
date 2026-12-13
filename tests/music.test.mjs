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

async function openWidget(t, responses) {
  const page = await browser.newPage({ locale: 'ru-RU', viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  const requests = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1') return route.continue();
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
  await page.goto(server.resolvedUrls.local[0]);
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
