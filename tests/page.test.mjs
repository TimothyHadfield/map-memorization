// Plays the quiz in a headless browser (WebKit iPhone, then laptop).
//   node tests/page.test.mjs [url] [screenshot folder]
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
const pw = (await import(pathToFileURL(homedir() + '/.claude/tools/node_modules/playwright/index.mjs'))).default;
const url = process.argv[2] || 'http://localhost:8104/', shots = process.argv[3];
let failed = 0;
const b = await pw.webkit.launch({ headless: true });
for (const [view, opts] of [['phone', pw.devices['iPhone 15']], ['laptop', { viewport: { width: 1440, height: 900 } }]]) {
  const check = (ok, msg) => { if (!ok) failed++; console.log(ok ? 'ok  ' : 'FAIL', view, msg); };
  const c = await b.newContext(opts);
  await c.addInitScript(() => { if (location.href.startsWith('http')) localStorage.setItem('tims-geoguesser-scores', '{"old-type-in":{"accuracy":80,"time":5}}'); });
  const p = await c.newPage(); const errors = []; const details = [];
  p.on('pageerror', e => errors.push(e.message));
  p.on('request', r => /detail\//.test(r.url()) && details.push(r.url()));
  const shot = (n) => shots && p.screenshot({ path: `${shots}/${view}-${n}.png` });
  const open = async (region, type) => {
    await p.evaluate(() => { if (AppState.currentScreen !== 'menu-screen') showScreen('menu-screen'); AppState.selectedCategories.clear(); createCategoryMarkers(); updateSelectionUI(); });
    await p.waitForTimeout(200);
    await p.locator(region).first().click();
    await p.click('.start-quiz-btn'); await p.click('text=' + type); await p.waitForTimeout(500);
  };
  await p.goto('about:blank'); await p.goto(url); await p.waitForFunction('geoJsonData', null, { timeout: 60000 }); await p.waitForTimeout(600);
  await shot('menu');
  const list = view === 'phone' ? '.category-overlay ' : '#menu-map ';
  check(details.length === 0, 'menu fetches no sharp outlines');
  check(await p.evaluate(() => document.documentElement.scrollHeight <= innerHeight), 'menu does not scroll the page');
  for (const id of ['cat-sa', 'cat-asia-all', 'cat-nca-all', 'cat-world-all']) {
    const r = await p.locator(list + '#' + id).first().boundingBox();
    check(r && r.x >= 0 && r.x + r.width <= p.viewportSize().width, `${id} is on screen sideways`);
  }
  if (view === 'phone') for (const w of [320, 393]) {
    await p.setViewportSize({ width: w, height: 659 }); await p.waitForTimeout(200);
    const t = await p.evaluate(() => { const r = [...document.querySelectorAll('.category-overlay .category-group')].map(x => x.getBoundingClientRect()); const l = Math.min(...r.map(x => x.left)); const m = f => Math.min(...r.filter(f).map(x => x.top)); return [m(x => x.left < l + 5), m(x => x.left > l + 5)]; });
    check(Math.abs(t[0] - t[1]) < 1, `both columns start level at ${w} (${t})`);
    if (w === 393) await shot('menu-cols');
  }
  await p.locator(list + '#cat-europe-all').first().click(); await p.waitForTimeout(200);
  check(await p.evaluate(() => getSelectedCountries().length === COUNTRY_DATA.categories.europe.length), 'Europe ticks every subregion');
  check(await p.locator(list + '#cat-europe-north').first().isChecked(), 'subregion shows ticked');
  await p.locator(list + '#cat-europe-north').first().click(); await p.waitForTimeout(200);
  check(await p.locator(list + '#cat-europe-all').first().evaluate(e => !e.checked && e.indeterminate), 'parent shows partly ticked');
  await shot('menu-picked');
  // South America, typed
  await open(list + '#cat-sa', 'Type In');
  await p.fill('#country-input', 'Brazil');
  check(await p.textContent('#quiz-progress') === '1 / 12', 'typing Brazil counts');
  check(await p.evaluate(() => { const r = document.getElementById('quiz-interface').getBoundingClientRect(), m = quizMap.getContainer().getBoundingClientRect(); return quizMap.latLngToContainerPoint([-55, -68]).y + m.top <= r.top && innerHeight - r.bottom < 1; }), 'Cape Horn is above the answer box');
  await shot('type');
  await p.fill('#country-input', 'per'); await p.evaluate(() => endQuiz()); await p.waitForTimeout(300);
  const btn = await p.locator('.results-btn.primary:visible').last().boundingBox();
  check(btn.y + btn.height <= p.viewportSize().height, 'Try Again is above the fold'); await shot('results');
  await p.locator('#results-screen .results-btn.primary').click(); await p.waitForTimeout(300);
  check(await p.inputValue('#country-input') === '', 'Try Again starts with an empty box');
  // Back: asks first in a quiz and keeps it, then goes to the menu; from the menu it leaves
  const back = async () => { await p.goBack({ timeout: 4000 }).catch(() => {}); await p.waitForTimeout(300); return p.evaluate(() => typeof AppState === 'undefined' ? 'left the site' : AppState.currentScreen).catch(() => 'left the site'); };
  await p.fill('#country-input', 'Chile');
  for (const n of [1, 2]) {
    const at = await back();
    check(at === 'quiz-screen' && await p.locator('#app-dialog.active').count() === 1, `Back in a quiz asks first (${n}, ${at})`);
    if (at !== 'quiz-screen') { await p.goto(url); await p.waitForFunction('geoJsonData'); await open(list + '#cat-sa', 'Type In'); await p.fill('#country-input', 'Chile'); continue; }
    if (n === 1) await shot('back-asks');
    await p.click('#app-dialog-cancel');
  }
  check(await p.textContent('#quiz-progress') === '1 / 12', 'Cancel keeps the quiz going');
  if (await back() === 'quiz-screen') await p.click('#app-dialog-ok');
  await p.waitForTimeout(300);
  check(await p.evaluate(() => typeof AppState !== 'undefined' && AppState.currentScreen === 'menu-screen').catch(() => false), 'OK quits to the menu');
  if (!/^http/.test(p.url())) { await p.goto(url); await p.waitForFunction('geoJsonData'); }
  for (const how of ['quiz type page', 'results']) {
    await open(list + '#cat-sa', 'Type In');
    await p.evaluate((h) => h === 'results' ? endQuiz() : showScreen('quiz-select-screen'), how);
    const at = await back(); check(at === 'menu-screen', `Back from the ${how} goes to the menu (${at})`);
    if (at !== 'menu-screen') { await p.goto(url); await p.waitForFunction('geoJsonData'); }
  }
  check(await back() === 'left the site', 'Back from the menu still leaves');
  await p.goto(url); await p.waitForFunction('geoJsonData'); await p.waitForTimeout(600);
  // Europe: Kosovo in view, tight fit
  await open(list + '#cat-europe-all', 'Spot on Map'); await shot('spot-europe');
  check(await p.evaluate(() => quizMap.getBounds().getWest() > -70), 'Europe is not zoomed out to South America');
  check(await p.evaluate(() => { const b = quizMap.getBounds(); return b.getEast() - b.getWest() < 160 && b.contains([35, 33]) && b.contains([64, -19]); }), 'Europe is framed without Siberia');
  // Oceania in one piece, circle on Kiribati and tappable
  await open(list + '#cat-oceania', 'Spot on Map'); await shot('spot-oceania');
  check(await p.evaluate(() => { const b = quizMap.getBounds(); return b.getEast() - b.getWest() < 230; }), 'Oceania fills the map');
  const kir = await p.evaluate(() => { const i = AppState.quiz.countries; i.unshift(...i.splice(i.indexOf('KIR'), 1)); showNextCountry(); const m = smallCountryCircles.find(c => c.countryIso === 'KIR'); const pt = quizMap.latLngToContainerPoint(m.getLatLng()), r = quizMap.getContainer().getBoundingClientRect(); return { x: pt.x + r.left, y: pt.y + r.top, lng: m.getLatLng().lng }; });
  check(kir.lng > 165 && kir.lng < 215, 'Kiribati circle is in the Pacific');
  await p.mouse.click(kir.x, kir.y); await p.waitForTimeout(150);
  check(await p.evaluate(() => AppState.quiz.answers.KIR?.correct === true), 'tapping the circle answers Kiribati');
  // sharp outlines arrive on zoom, keep their colour, and leave again
  await p.evaluate(() => quizMap.setView([-18, 178], 8, { animate: false })); await p.waitForTimeout(1500);
  const near = await p.evaluate(() => countryLayers.FJI.sharp && MapData.polygons(countryLayers.FJI.feature).flat(2).length < countryLayers.FJI.getLatLngs().flat(2).length);
  check(near, 'Fiji sharpens when zoomed in'); await shot('fiji');
  check(details.length > 0 && details.length < 30, `only nearby outlines fetched (${details.length})`);
  await p.evaluate(() => quizMap.setZoom(3, { animate: false })); await p.waitForTimeout(300);
  check(await p.evaluate(() => !countryLayers.FJI.sharp), 'and goes light again when zoomed out');
  check(await p.evaluate(() => countryLayers.KIR.options.fillColor === '#4CAF50'), 'answer colour kept');
  // reveal: flashing stops as soon as it is answered
  await p.evaluate(() => { const t = AppState.quiz.countries[1], w = AppState.quiz.countries[2]; for (let i = 0; i < 3; i++) handleCountryClick(w); handleCountryClick(t); window.T = t; });
  await p.waitForTimeout(700);
  check(await p.evaluate(() => countryLayers[T].options.fillOpacity === 1), 'revealed country stays solid after the tap');
  check(await p.evaluate(() => document.querySelectorAll('.country-label').length <= 1), 'one wrong-name label at a time');
  check(await p.evaluate(() => JSON.parse(localStorage['tims-geoguesser-scores'])['old-type-in'].accuracy === 80), 'saved scores kept');
  // broken settings must not stop the app
  await p.evaluate(() => { localStorage['tims-geoguesser-settings'] = '{bad'; });
  await p.reload(); await p.waitForTimeout(1200);
  check(await p.evaluate(() => !!geoJsonData), 'unreadable settings do not break the page');
  check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll');
  check(errors.length === 0, 'no errors ' + errors.join(' | '));
  await c.close();
}
await b.close();
console.log(failed ? `FAILED ${failed}` : 'PASS');
process.exit(failed ? 1 : 0);
