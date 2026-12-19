// ============================================================================
//  ESP32_20251208 – živý náhled LED kroužku (cenový semafor + cenové hodiny)
//  Vkládá se přes web_server.js_include. Data bere ze streamu /events.
//  Logika výpočtu musí odpovídat efektu "Cenové hodiny" ve firmwaru.
// ============================================================================
(() => {
  const N = 24;

  // --- názvy entit (musí odpovídat "name:" v YAML) ---
  const E = {
    grid: 'sensor/Výkon sítě',
    price: 'sensor/Cena teď',
    fc: 'text_sensor/Předpověď (data)',
    status: 'text_sensor/Stav kroužku',
    cheapest: 'text_sensor/Nejlevnější hodina (12 h)',
    light: 'light/Kroužek',
    test: 'switch/Test montáže (LED 12:00 bíle)',
    rgb: 'switch/Test RGB (duha)',
    thrG: 'number/Zelená do',
    thrR: 'number/Červená od',
    relSpan: 'number/Relativní škála – min. rozpětí',
    pvW: 'number/Přetok pro zelený semafor',
    holdS: 'number/Doba semaforu',
    holdC: 'number/Doba hodin',
    trans: 'number/Délka přechodu (dýchání)',
    marker: 'number/Ručička – podíl bílé',
    floor: 'number/Jas v nádechu (0 = do tmy)',
    bDay: 'number/Jas den',
    bNight: 'number/Jas noc (0 = vypnuto)',
    nStart: 'number/Noc od',
    nEnd: 'number/Noc do',
    mode: 'select/Režim zobrazení',
    scale: 'select/Barevná škála',
  };

  // --- stav entit ze streamu ---
  const S = {};
  const num = (k, def) => { const d = S[E[k]]; const v = d ? parseFloat(d.value) : NaN; return isNaN(v) ? def : v; };
  const str = (k) => { const d = S[E[k]]; return d ? String(d.value ?? d.state ?? '') : ''; };

  let fcStart = 0, fc = [];
  function parseForecast(x) {
    fc = []; fcStart = 0;
    const i = (x || '').indexOf(';');
    if (i < 0) return;
    fcStart = parseInt(x.slice(0, i), 10) || 0;
    fc = x.slice(i + 1).split(',').filter(Boolean).map(parseFloat);
  }

  // --- vzhled karty ---
  const style = document.createElement('style');
  style.textContent = `
  .rp{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;max-width:900px;margin:12px auto;padding:16px;
      border-radius:12px;border:1px solid rgba(127,127,127,.25);display:flex;flex-wrap:wrap;gap:20px;align-items:center}
  .rp-ring{background:#0d0d0d;border-radius:12px;padding:10px;line-height:0}
  .rp-side{flex:1;min-width:260px}
  .rp-tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:12px}
  .rp-tile{background:rgba(127,127,127,.1);border-radius:8px;padding:8px 10px}
  .rp-l{font-size:12px;opacity:.7}.rp-v{font-size:17px;font-weight:500}
  .rp-chart{width:100%;height:110px}
  .rp-h{font-size:12px;opacity:.7;margin:4px 0}
  @media (prefers-color-scheme: dark){.rp{color:#eee}}`;
  document.head.appendChild(style);

  const card = document.createElement('div');
  card.className = 'rp';
  card.innerHTML = `
    <div class="rp-ring"><svg id="rp-svg" width="230" height="230" viewBox="0 0 260 260"></svg></div>
    <div class="rp-side">
      <div class="rp-tiles">
        <div class="rp-tile"><div class="rp-l">Stav</div><div class="rp-v" id="rp-st">–</div></div>
        <div class="rp-tile"><div class="rp-l">Cena teď</div><div class="rp-v" id="rp-pr">–</div></div>
        <div class="rp-tile"><div class="rp-l">Síť</div><div class="rp-v" id="rp-gr">–</div></div>
        <div class="rp-tile"><div class="rp-l">Nejlevnější (12 h)</div><div class="rp-v" id="rp-ch">–</div></div>
      </div>
      <div class="rp-h">Cena na dalších 24 h (Kč/kWh)</div>
      <svg class="rp-chart" id="rp-chart" viewBox="0 0 480 110" preserveAspectRatio="none"></svg>
    </div>`;
  const app = document.querySelector('esp-app');
  document.body.insertBefore(card, app || document.body.firstChild);

  const NS = 'http://www.w3.org/2000/svg';
  const svg = card.querySelector('#rp-svg');
  const leds = [];
  for (let k = 0; k < N; k++) {
    // +0.5: střed diody = střed jejího 30min intervalu → celé hodiny padnou do mezery mezi diodami
    const a = ((k + 0.5) / N) * 2 * Math.PI - Math.PI / 2;
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', 130 + 105 * Math.cos(a));
    c.setAttribute('cy', 130 + 105 * Math.sin(a));
    c.setAttribute('r', 9.5);
    svg.appendChild(c); leds.push(c);
  }
  const clockTxt = document.createElementNS(NS, 'text');
  Object.entries({ x: 130, y: 128, 'text-anchor': 'middle', fill: '#ccc', 'font-size': 26 }).forEach(([k, v]) => clockTxt.setAttribute(k, v));
  const modeTxt = document.createElementNS(NS, 'text');
  Object.entries({ x: 130, y: 154, 'text-anchor': 'middle', fill: '#888', 'font-size': 13 }).forEach(([k, v]) => modeTxt.setAttribute(k, v));
  svg.append(clockTxt, modeTxt);

  // --- výpočty (shodné s firmwarem) ---
  const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
  const ease = (x) => (1 - Math.cos(clamp(x, 0, 1) * Math.PI)) / 2;
  const priceAt = (ts) => {
    if (!fc.length || ts < fcStart) return null;
    const i = Math.floor((ts - fcStart) / 3600);
    return i < fc.length ? fc[i] : null;
  };
  function scaleBounds(price, tNow) {
    let lo = num('thrG', 7), hi = num('thrR', 10);
    if (str('scale').startsWith('Relativní')) {
      let mn = price, mx = price;
      for (let ts = tNow; ts < tNow + 12 * 3600; ts += 1800) {
        const p = priceAt(ts); if (p !== null) { mn = Math.min(mn, p); mx = Math.max(mx, p); }
      }
      const span = num('relSpan', 1.5);
      if (mx - mn < span) { const mid = (mn + mx) / 2; mn = mid - span / 2; mx = mid + span / 2; }
      lo = mn; hi = mx;
    }
    if (hi <= lo) hi = lo + 0.01;
    return [lo, hi];
  }
  const priceColor = (p, lo, hi) => {
    const t = clamp((p - lo) / (hi - lo), 0, 1);
    if (t < 0.5) { const u = t * 2; return [255 * u, 255 - 95 * u, 0]; }
    const u = (t - 0.5) * 2; return [255, 160 * (1 - u), 0];
  };
  const OFF = [28, 28, 28];
  const hsv = (h) => {   // h 0–1, plná sytost a jas
    const i = Math.floor(h * 6), f = h * 6 - i, q = 255 * (1 - f), t = 255 * f;
    return [[255, t, 0], [q, 255, 0], [0, 255, t], [0, q, 255], [t, 0, 255], [255, 0, q]][i % 6];
  };
  const paint = (k, c, f) => {
    f = clamp(f, 0, 1);
    const m = (i) => Math.round(c[i] * f + OFF[i] * (1 - f));
    leds[k].setAttribute('fill', `rgb(${m(0)},${m(1)},${m(2)})`);
  };

  // --- snímek animace ---
  function frame() {
    const nowMs = Date.now(), tNow = Math.floor(nowMs / 1000), d0 = new Date(nowMs);
    clockTxt.textContent = String(d0.getHours()).padStart(2, '0') + ':' + String(d0.getMinutes()).padStart(2, '0');
    const status = str('status');
    const price = num('price', NaN), grid = num('grid', NaN);
    const lightOn = (S[E.light]?.state ?? 'ON') === 'ON';

    // vypnuté světlo / test / bez dat
    if (!lightOn) { leds.forEach((_, k) => paint(k, OFF, 0)); modeTxt.textContent = 'vypnuto'; return requestAnimationFrame(frame); }
    if (S[E.test]?.value === true) {
      leds.forEach((_, k) => paint(k, OFF, 0)); paint(0, [255, 255, 255], 1); paint(1, [0, 0, 255], 1);
      modeTxt.textContent = 'test montáže'; return requestAnimationFrame(frame);
    }
    if (S[E.rgb]?.value === true) {
      const shift = (nowMs % 3000) / 3000;
      for (let k = 0; k < N; k++) paint(k, hsv((((k / N - shift) % 1) + 1) % 1), 1);
      modeTxt.textContent = 'test RGB'; return requestAnimationFrame(frame);
    }
    if (isNaN(price) || status === 'Bez dat z HA') {
      const ph = (nowMs % 5000) / 5000, e = ease(ph < 0.5 ? ph * 2 : 2 - ph * 2);
      leds.forEach((_, k) => paint(k, [255, 255, 255], 0.05 + 0.3 * e)); modeTxt.textContent = 'bez dat';
      return requestAnimationFrame(frame);
    }

    const [lo, hi] = scaleBounds(price, tNow);
    const pv = !isNaN(grid) && grid < -num('pvW', 300);
    const sem = pv ? [0, 255, 0] : priceColor(price, lo, hi);

    // noční režim
    const h = d0.getHours(), ns = num('nStart', 22), ne = num('nEnd', 6);
    const night = ns !== ne && (ns < ne ? (h >= ns && h < ne) : (h >= ns || h < ne));
    if (night) {
      const b = num('bNight', 8) / 100;
      leds.forEach((_, k) => paint(k, sem, b > 0 ? Math.max(b, 0.15) : 0));
      modeTxt.textContent = 'noc'; return requestAnimationFrame(frame);
    }

    // fáze cyklu – ukotvená na reálný čas (stejně jako firmware)
    const mode = str('mode');
    let clock = mode === 'Jen hodiny', env = 1, sweep = 1, trans = false;
    const fl = clamp(num('floor', 40) / 100, 0, 0.9);
    if (mode === 'Střídat' || mode === '') {
      const tr = Math.floor(num('trans', 3000)), pause = 200;
      let fi = tr > pause ? Math.floor((tr - pause) / 2) : 1; if (fi < 1) fi = 1;
      const hs = Math.floor(num('holdS', 10) * 1000), hc = Math.floor(num('holdC', 10) * 1000);
      const segS = fi + hs + fi + pause, segC = fi + hc + fi + pause;
      const t = nowMs % (segS + segC);
      let lt = t, hold = hs;
      if (t >= segS) { clock = true; lt = t - segS; hold = hc; }
      const breath = (x) => (fl > 0.001 ? ease(x) : Math.sin(clamp(x, 0, 1) * Math.PI / 2));   // shodné s firmwarem
      if (lt < fi) { env = breath(lt / fi); sweep = lt / fi; trans = true; }
      else if (lt < fi + hold) env = 1;
      else if (lt < 2 * fi + hold) { env = breath(1 - (lt - fi - hold) / fi); trans = true; }
      else { env = 0; trans = true; }
    }
    modeTxt.textContent = trans ? 'přechod' : clock ? 'cenové hodiny' : 'semafor';
    // Náhled ukazuje barvy v plném jasu; "Jas den" se v něm záměrně neprojevuje (byl by na obrazovce nečitelný).

    if (!clock) { leds.forEach((_, k) => paint(k, sem, fl + (1 - fl) * env)); return requestAnimationFrame(frame); }

    const slot = 43200 / N;
    const sec12 = (d0.getHours() % 12) * 3600 + d0.getMinutes() * 60 + d0.getSeconds();
    const cur = Math.floor(sec12 / slot), slotStart = tNow - (sec12 % slot);
    const mk = num('marker', 50) / 100;
    for (let k = 0; k < N; k++) {
      const d = (k - cur + N) % N, p = priceAt(slotStart + d * slot);
      if (p === null) { paint(k, OFF, 0); continue; }
      let c = priceColor(p, lo, hi);
      if (d === 0) c = c.map((v) => v + (255 - v) * mk);
      paint(k, c, fl + (1 - fl) * env * clamp(sweep * N - d, 0, 1));
    }
    requestAnimationFrame(frame);
  }

  // --- graf cen (překresluje se jednou za 5 s) ---
  const chart = card.querySelector('#rp-chart');
  function drawChart() {
    const tNow = Math.floor(Date.now() / 1000);
    chart.innerHTML = '';
    if (!fc.length) return;
    const price = num('price', fc[0]);
    const [lo, hi] = scaleBounds(price, tNow);
    const first = Math.max(0, Math.floor((tNow - fcStart) / 3600));
    const vals = fc.slice(first, first + 24);
    const mx = Math.max(...vals), mn = Math.min(0, ...vals), H = 90, W = 480 / 24;
    vals.forEach((p, i) => {
      const bh = Math.max(2, ((p - mn) / (mx - mn || 1)) * H);
      const c = priceColor(p, lo, hi);
      const r = document.createElementNS(NS, 'rect');
      Object.entries({ x: i * W + 1.5, y: H - bh, width: W - 3, height: bh, rx: 2,
        fill: `rgb(${c.map(Math.round).join(',')})`, opacity: i === 0 ? 1 : 0.8 }).forEach(([k, v]) => r.setAttribute(k, v));
      const hr = new Date((fcStart + (first + i) * 3600) * 1000).getHours();
      const tt = document.createElementNS(NS, 'title'); tt.textContent = `${String(hr).padStart(2, '0')}:00  ${p.toFixed(2)} Kč/kWh`;
      r.appendChild(tt); chart.appendChild(r);
      if (i % 3 === 0) {
        const tx = document.createElementNS(NS, 'text');
        Object.entries({ x: i * W + W / 2, y: 106, 'text-anchor': 'middle', 'font-size': 11, fill: 'currentColor', opacity: 0.7 })
          .forEach(([k, v]) => tx.setAttribute(k, v));
        tx.textContent = String(hr).padStart(2, '0');
        chart.appendChild(tx);
      }
    });
  }

  function updateTiles() {
    const set = (id, v) => { card.querySelector(id).textContent = v; };
    set('#rp-st', str('status') || '–');
    const p = num('price', NaN); set('#rp-pr', isNaN(p) ? '–' : `${p.toFixed(2)} Kč`);
    const g = num('grid', NaN); set('#rp-gr', isNaN(g) ? '–' : g < 0 ? `dodávka ${Math.round(-g)} W` : `odběr ${Math.round(g)} W`);
    set('#rp-ch', str('cheapest') || '–');
  }

  // --- stream událostí ---
  const es = new EventSource('/events');
  es.addEventListener('state', (e) => {
    try {
      const d = JSON.parse(e.data);
      S[d.id] = d;
      if (d.id === E.fc) { parseForecast(String(d.value ?? d.state ?? '')); drawChart(); }
      updateTiles();
    } catch (_) { /* ignorovat nečitelné zprávy */ }
  });

  setInterval(drawChart, 5000);
  requestAnimationFrame(frame);
})();
