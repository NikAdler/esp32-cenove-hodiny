// ============================================================================
//  cenove-hodiny-card – Lovelace karta: živá simulace LED kroužku
//  (cenový semafor + cenové hodiny) pro zařízení ESP32_20251208.
//
//  Data bere přímo z Home Assistantu:
//    - cena a předpověď:  sensor.goodwe_inverter_cena_spotreby (+ atribut price_list)
//    - výkon sítě:        sensor.go_econtroller_grid_power (+ odběr / − dodávka)
//    - nastavení:         entity zařízení ESP32_20251208 (hledají se podle friendly_name)
//
//  Logika výpočtu MUSÍ odpovídat efektu "Cenové hodiny" ve firmwaru
//  (esphome/esp32-20251208.yaml) a esphome/ring_preview.js.
//
//  Konfigurace (vše volitelné):
//    type: custom:cenove-hodiny-card
//    device_name: ESP32_20251208
//    price_entity: sensor.goodwe_inverter_cena_spotreby
//    grid_entity: sensor.go_econtroller_grid_power
//    show_chart: true
//    show_tiles: true
//    layout: auto          # auto | horizontal | vertical
//    ring_size: 0          # px, 0 = automaticky podle šířky karty
//
//  Velikost karty: v zobrazení „Sekce“ jde měnit tažením / na kartě Rozvržení
//  v editoru (getGridOptions). Obsah se přizpůsobuje šířce (CSS container queries).
// ============================================================================
const CH_VERSION = '1.3.0';

// Názvy entit v ESPHome (musí odpovídat "name:" v YAML)
const CH_NAMES = {
  status: 'Stav kroužku',
  light: 'Kroužek',
  test: 'Test montáže (LED 12:00 bíle)',
  rgb: 'Test RGB (duha)',
  thrG: 'Zelená do',
  thrR: 'Červená od',
  relSpan: 'Relativní škála – min. rozpětí',
  pvW: 'Přetok pro zelený semafor',
  holdS: 'Doba semaforu',
  holdC: 'Doba hodin',
  trans: 'Délka přechodu (dýchání)',
  marker: 'Ručička – podíl bílé',
  floor: 'Jas v nádechu (0 = do tmy)',
  nStart: 'Noc od',
  nEnd: 'Noc do',
  bNight: 'Jas noc (0 = vypnuto)',
  mode: 'Režim zobrazení',
  scale: 'Barevná škála',
};

class CenoveHodinyCard extends HTMLElement {
  setConfig(config) {
    this._cfg = {
      device_name: 'ESP32_20251208',
      price_entity: 'sensor.goodwe_inverter_cena_spotreby',
      grid_entity: 'sensor.go_econtroller_grid_power',
      show_chart: true,
      show_tiles: true,
      layout: 'auto',
      ring_size: 0,
      ...config,
    };
    this._ids = null;
    if (!this.shadowRoot) this._build();
    this._applyLayout();
  }

  _applyLayout() {
    const r = this.shadowRoot; if (!r) return;
    const wrap = r.querySelector('.wrap');
    wrap.className = `wrap ${['horizontal', 'vertical'].includes(this._cfg.layout) ? this._cfg.layout : 'auto'}`;
    const rs = parseInt(this._cfg.ring_size, 10);
    if (rs > 0) wrap.style.setProperty('--ring-size', `${rs}px`); else wrap.style.removeProperty('--ring-size');
    r.querySelector('.tiles').style.display = this._cfg.show_tiles === false ? 'none' : '';
    r.getElementById('chartbox').style.display = this._cfg.show_chart === false ? 'none' : '';
    const side = r.querySelector('.side');
    side.style.display = this._cfg.show_tiles === false && this._cfg.show_chart === false ? 'none' : '';
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (first || !this._ids) this._resolve();
    this._parseForecast();
    this._updateTiles();
  }

  getCardSize() { return this._cfg?.show_chart === false ? 4 : 6; }
  static getStubConfig() { return {}; }

  // Zobrazení „Sekce“: výchozí a minimální velikost, uživatel může měnit
  getGridOptions() { return { columns: 12, rows: 5, min_columns: 4, min_rows: 3 }; }

  // Vizuální editor karty (HA vygeneruje formulář ze schématu)
  static getConfigForm() {
    const labels = {
      layout: 'Rozvržení', ring_size: 'Velikost kroužku (0 = automaticky)', show_tiles: 'Zobrazit dlaždice',
      show_chart: 'Zobrazit graf', device_name: 'Název zařízení ESPHome', price_entity: 'Entita ceny', grid_entity: 'Entita výkonu sítě',
    };
    return {
      schema: [
        { name: 'layout', selector: { select: { mode: 'dropdown', options: [
          { value: 'auto', label: 'Automaticky podle šířky' }, { value: 'horizontal', label: 'Vedle sebe' }, { value: 'vertical', label: 'Pod sebou' }] } } },
        { name: 'ring_size', selector: { number: { min: 0, max: 400, step: 10, mode: 'slider', unit_of_measurement: 'px' } } },
        { type: 'grid', name: '', schema: [
          { name: 'show_tiles', selector: { boolean: {} } },
          { name: 'show_chart', selector: { boolean: {} } }] },
        { name: 'device_name', selector: { text: {} } },
        { name: 'price_entity', selector: { entity: { domain: 'sensor' } } },
        { name: 'grid_entity', selector: { entity: { domain: 'sensor' } } },
      ],
      computeLabel: (s) => labels[s.name],
    };
  }

  connectedCallback() { this._run = true; requestAnimationFrame(() => this._frame()); this._chartTimer = setInterval(() => this._drawChart(), 5000); }
  disconnectedCallback() { this._run = false; clearInterval(this._chartTimer); }

  // ---------- nalezení entit zařízení podle friendly_name ----------
  _resolve() {
    if (!this._hass) return;
    const dev = this._cfg.device_name;
    const all = Object.values(this._hass.states);
    const ids = {};
    for (const [key, name] of Object.entries(CH_NAMES)) {
      const exact = `${dev} ${name}`;
      const hit = all.find((s) => s.attributes.friendly_name === exact)
        || all.find((s) => (s.attributes.friendly_name || '').endsWith(` ${name}`) && s.entity_id.includes(dev.toLowerCase()));
      if (hit) ids[key] = hit.entity_id;
    }
    this._ids = ids;
  }

  _st(key) { const id = this._ids?.[key]; return id ? this._hass.states[id] : undefined; }
  _num(key, def) { const v = parseFloat(this._st(key)?.state); return isNaN(v) ? def : v; }
  _str(key) { return this._st(key)?.state ?? ''; }

  // ---------- předpověď z atributu price_list ----------
  _parseForecast() {
    const s = this._hass?.states[this._cfg.price_entity];
    const list = s?.attributes?.price_list;
    if (!Array.isArray(list) || list === this._lastList) return;
    this._lastList = list;
    this._prices = new Map();
    for (const p of list) {
      const ts = Math.floor(Date.parse(p.start) / 1000);
      const v = parseFloat(p.price_kwh);
      if (!isNaN(ts) && !isNaN(v)) this._prices.set(Math.floor(ts / 3600), v);
    }
    this._drawChart();
  }
  _priceAt(ts) { const v = this._prices?.get(Math.floor(ts / 3600)); return v === undefined ? null : v; }

  // ---------- DOM ----------
  _build() {
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        :host{display:block;height:100%}
        ha-card{display:block;padding:14px;height:100%;box-sizing:border-box;container-type:inline-size;overflow:hidden}
        .wrap{display:grid;grid-template-columns:auto minmax(0,1fr);gap:14px;align-items:center}
        .ring{background:#0d0d0d;border-radius:12px;padding:6px;line-height:0;box-sizing:border-box;
              width:var(--ring-size,clamp(130px,38cqw,260px));aspect-ratio:1}
        .ring svg{width:100%;height:100%;display:block}
        .side{min-width:0}
        .wrap.vertical{grid-template-columns:minmax(0,1fr)}
        .wrap.vertical .ring{margin:0 auto;width:var(--ring-size,min(280px,80cqw))}
        @container (max-width: 440px){
          .wrap.auto{grid-template-columns:minmax(0,1fr)}
          .wrap.auto .ring{margin:0 auto;width:var(--ring-size,min(280px,80cqw))}
        }
        .tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:10px}
        .tile{background:var(--secondary-background-color,rgba(127,127,127,.1));border-radius:8px;padding:6px 10px;min-width:0}
        .l{font-size:12px;color:var(--secondary-text-color);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .v{font-size:16px;font-weight:500;color:var(--primary-text-color);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        @container (max-width: 620px){ .tile{padding:5px 8px} .v{font-size:14px} .l{font-size:11px} }
        .h{font-size:12px;color:var(--secondary-text-color);margin:2px 0 4px}
        svg.chart{width:100%;height:100px;color:var(--secondary-text-color)}
        .warn{font-size:12px;color:var(--warning-color,#e6a100);margin-top:6px}
      </style>
      <ha-card>
        <div class="wrap">
          <div class="ring"><svg id="ring" viewBox="0 0 260 260"></svg></div>
          <div class="side">
            <div class="tiles">
              <div class="tile"><div class="l">Stav</div><div class="v" id="st">–</div></div>
              <div class="tile"><div class="l">Cena teď</div><div class="v" id="pr">–</div></div>
              <div class="tile"><div class="l">Síť</div><div class="v" id="gr">–</div></div>
              <div class="tile"><div class="l" title="Nejlevnější hodina v příštích 12 h">Nejlevnější</div><div class="v" id="ch">–</div></div>
            </div>
            <div id="chartbox"><div class="h">Cena na dalších 24 h (Kč/kWh)</div>
              <svg class="chart" id="chart" viewBox="0 0 480 110" preserveAspectRatio="none"></svg></div>
            <div class="warn" id="warn"></div>
          </div>
        </div>
      </ha-card>`;
    const NS = 'http://www.w3.org/2000/svg';
    const svg = root.getElementById('ring');
    this._leds = [];
    for (let k = 0; k < 24; k++) {
      // +0.5: střed diody = střed jejího 30min intervalu → celé hodiny padnou do mezery mezi diodami
      const a = ((k + 0.5) / 24) * 2 * Math.PI - Math.PI / 2;
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', 130 + 105 * Math.cos(a)); c.setAttribute('cy', 130 + 105 * Math.sin(a)); c.setAttribute('r', 9.5);
      svg.appendChild(c); this._leds.push(c);
    }
    const mk = (y, size, fill) => { const t = document.createElementNS(NS, 'text');
      Object.entries({ x: 130, y, 'text-anchor': 'middle', fill, 'font-size': size }).forEach(([k, v]) => t.setAttribute(k, v));
      svg.appendChild(t); return t; };
    this._clockTxt = mk(128, 26, '#ccc');
    this._modeTxt = mk(154, 13, '#888');
  }

  // ---------- výpočty (shodné s firmwarem) ----------
  static clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  static ease(x) { return (1 - Math.cos(CenoveHodinyCard.clamp(x, 0, 1) * Math.PI)) / 2; }

  _bounds(price, tNow) {
    let lo = this._num('thrG', 7), hi = this._num('thrR', 10);
    if (this._str('scale').startsWith('Relativní')) {
      let mn = price, mx = price;
      for (let ts = tNow; ts < tNow + 12 * 3600; ts += 1800) {
        const p = this._priceAt(ts); if (p !== null) { mn = Math.min(mn, p); mx = Math.max(mx, p); }
      }
      const span = this._num('relSpan', 1.5);
      if (mx - mn < span) { const mid = (mn + mx) / 2; mn = mid - span / 2; mx = mid + span / 2; }
      lo = mn; hi = mx;
    }
    if (hi <= lo) hi = lo + 0.01;
    return [lo, hi];
  }
  static color(p, lo, hi) {
    const t = CenoveHodinyCard.clamp((p - lo) / (hi - lo), 0, 1);
    if (t < 0.5) { const u = t * 2; return [255 * u, 255 - 95 * u, 0]; }
    const u = (t - 0.5) * 2; return [255, 160 * (1 - u), 0];
  }
  _paint(k, c, f) {
    const OFF = [28, 28, 28]; f = CenoveHodinyCard.clamp(f, 0, 1);
    const m = (i) => Math.round(c[i] * f + OFF[i] * (1 - f));
    this._leds[k].setAttribute('fill', `rgb(${m(0)},${m(1)},${m(2)})`);
  }
  _all(c, f) { for (let k = 0; k < 24; k++) this._paint(k, c, f); }

  _frame() {
    if (!this._run) return;
    requestAnimationFrame(() => this._frame());
    if (!this._hass || !this._leds) return;
    const C = CenoveHodinyCard, N = 24;
    const nowMs = Date.now(), tNow = Math.floor(nowMs / 1000), d0 = new Date(nowMs);
    this._clockTxt.textContent = String(d0.getHours()).padStart(2, '0') + ':' + String(d0.getMinutes()).padStart(2, '0');

    const priceS = this._hass.states[this._cfg.price_entity];
    const price = parseFloat(priceS?.state);
    const grid = parseFloat(this._hass.states[this._cfg.grid_entity]?.state);
    const status = this._str('status');

    if (this._st('light') && this._str('light') !== 'on') { this._all([0, 0, 0], 0); this._modeTxt.textContent = 'vypnuto'; return; }
    if (this._str('test') === 'on') { this._all([0, 0, 0], 0); this._paint(0, [255, 255, 255], 1); this._paint(1, [0, 0, 255], 1); this._modeTxt.textContent = 'test montáže'; return; }
    if (this._str('rgb') === 'on') {
      const shift = (nowMs % 3000) / 3000;
      for (let k = 0; k < N; k++) {
        const h = (((k / N - shift) % 1) + 1) % 1, i = Math.floor(h * 6), f = h * 6 - i, q = 255 * (1 - f), t = 255 * f;
        this._paint(k, [[255, t, 0], [q, 255, 0], [0, 255, t], [0, q, 255], [t, 0, 255], [255, 0, q]][i % 6], 1);
      }
      this._modeTxt.textContent = 'test RGB'; return;
    }
    if (isNaN(price) || status === 'Bez dat z HA') {
      const ph = (nowMs % 5000) / 5000, e = C.ease(ph < 0.5 ? ph * 2 : 2 - ph * 2);
      this._all([255, 255, 255], 0.05 + 0.3 * e); this._modeTxt.textContent = 'bez dat'; return;
    }

    const [lo, hi] = this._bounds(price, tNow);
    const pv = !isNaN(grid) && grid < -this._num('pvW', 300);
    const sem = pv ? [0, 255, 0] : C.color(price, lo, hi);

    const h = d0.getHours(), ns = this._num('nStart', 22), ne = this._num('nEnd', 6);
    if (ns !== ne && (ns < ne ? (h >= ns && h < ne) : (h >= ns || h < ne))) {
      const b = this._num('bNight', 8) / 100;
      this._all(sem, b > 0 ? Math.max(b, 0.15) : 0); this._modeTxt.textContent = 'noc'; return;
    }

    const mode = this._str('mode');
    let clock = mode === 'Jen hodiny', env = 1, sweep = 1, trans = false;
    const fl = C.clamp(this._num('floor', 40) / 100, 0, 0.9);
    if (mode === 'Střídat' || mode === '') {
      const tr = Math.floor(this._num('trans', 3000)), pause = 200;
      let fi = tr > pause ? Math.floor((tr - pause) / 2) : 1; if (fi < 1) fi = 1;
      const hs = Math.floor(this._num('holdS', 10) * 1000), hc = Math.floor(this._num('holdC', 10) * 1000);
      const segS = fi + hs + fi + pause, segC = fi + hc + fi + pause;
      const t = nowMs % (segS + segC);
      let lt = t, hold = hs;
      if (t >= segS) { clock = true; lt = t - segS; hold = hc; }
      const breath = (x) => (fl > 0.001 ? C.ease(x) : Math.sin(C.clamp(x, 0, 1) * Math.PI / 2));   // shodné s firmwarem
      if (lt < fi) { env = breath(lt / fi); sweep = lt / fi; trans = true; }
      else if (lt < fi + hold) env = 1;
      else if (lt < 2 * fi + hold) { env = breath(1 - (lt - fi - hold) / fi); trans = true; }
      else { env = 0; trans = true; }
    }
    this._modeTxt.textContent = trans ? 'přechod' : clock ? 'cenové hodiny' : 'semafor';
    if (!clock) { this._all(sem, fl + (1 - fl) * env); return; }

    const slot = 43200 / N;
    const sec12 = (d0.getHours() % 12) * 3600 + d0.getMinutes() * 60 + d0.getSeconds();
    const cur = Math.floor(sec12 / slot), slotStart = tNow - (sec12 % slot);
    const mk = this._num('marker', 50) / 100;
    for (let k = 0; k < N; k++) {
      const d = (k - cur + N) % N, p = this._priceAt(slotStart + d * slot);
      if (p === null) { this._paint(k, [0, 0, 0], 0); continue; }
      let c = C.color(p, lo, hi);
      if (d === 0) c = c.map((v) => v + (255 - v) * mk);
      this._paint(k, c, fl + (1 - fl) * env * C.clamp(sweep * N - d, 0, 1));
    }
  }

  // ---------- dlaždice a graf ----------
  _updateTiles() {
    const r = this.shadowRoot; if (!r || !this._hass) return;
    const set = (id, v) => { r.getElementById(id).textContent = v; };
    const st = this._st('status');
    set('st', st ? (st.state === 'unavailable' ? 'ESP offline' : st.state) : '–');
    const p = parseFloat(this._hass.states[this._cfg.price_entity]?.state);
    set('pr', isNaN(p) ? '–' : `${p.toFixed(2).replace('.', ',')} Kč`);
    const g = parseFloat(this._hass.states[this._cfg.grid_entity]?.state);
    const pw = (w) => (Math.abs(w) >= 1000 ? `${(Math.abs(w) / 1000).toFixed(1).replace('.', ',')} kW` : `${Math.round(Math.abs(w))} W`);
    set('gr', isNaN(g) ? '–' : g < 0 ? `dodávka ${pw(g)}` : `odběr ${pw(g)}`);
    // nejlevnější hodina v příštích 12 h
    const tNow = Math.floor(Date.now() / 1000); let best = null, bestTs = 0;
    for (let ts = tNow - (tNow % 3600); ts < tNow + 12 * 3600; ts += 3600) {
      const v = this._priceAt(ts); if (v !== null && (best === null || v < best)) { best = v; bestTs = ts; }
    }
    set('ch', best === null ? '–' : `${String(new Date(bestTs * 1000).getHours()).padStart(2, '0')}:00 · ${best.toFixed(2).replace('.', ',')}`);
    const missing = Object.keys(CH_NAMES).filter((k) => !this._ids?.[k]);
    r.getElementById('warn').textContent = missing.length === Object.keys(CH_NAMES).length
      ? `Nenalezeny entity zařízení „${this._cfg.device_name}“ – používám výchozí nastavení.` : '';
  }

  _drawChart() {
    const r = this.shadowRoot; if (!r || !this._prices || !this._hass) return;
    const chart = r.getElementById('chart'); chart.innerHTML = '';
    const NS = 'http://www.w3.org/2000/svg';
    const tNow = Math.floor(Date.now() / 1000), h0 = tNow - (tNow % 3600);
    const vals = [];
    for (let i = 0; i < 24; i++) { const v = this._priceAt(h0 + i * 3600); if (v === null) break; vals.push(v); }
    if (!vals.length) return;
    const price = parseFloat(this._hass.states[this._cfg.price_entity]?.state);
    const [lo, hi] = this._bounds(isNaN(price) ? vals[0] : price, tNow);
    const mx = Math.max(...vals), mn = Math.min(0, ...vals), H = 90, W = 480 / 24;
    vals.forEach((p, i) => {
      const bh = Math.max(2, ((p - mn) / (mx - mn || 1)) * H);
      const c = CenoveHodinyCard.color(p, lo, hi);
      const rect = document.createElementNS(NS, 'rect');
      Object.entries({ x: i * W + 1.5, y: H - bh, width: W - 3, height: bh, rx: 2,
        fill: `rgb(${c.map(Math.round).join(',')})`, opacity: i === 0 ? 1 : 0.8 }).forEach(([k, v]) => rect.setAttribute(k, v));
      const hr = new Date((h0 + i * 3600) * 1000).getHours();
      const tt = document.createElementNS(NS, 'title'); tt.textContent = `${String(hr).padStart(2, '0')}:00  ${p.toFixed(2)} Kč/kWh`;
      rect.appendChild(tt); chart.appendChild(rect);
      if (i % 3 === 0) {
        const tx = document.createElementNS(NS, 'text');
        Object.entries({ x: i * W + W / 2, y: 106, 'text-anchor': 'middle', 'font-size': 11, fill: 'currentColor' })
          .forEach(([k, v]) => tx.setAttribute(k, v));
        tx.textContent = String(hr).padStart(2, '0'); chart.appendChild(tx);
      }
    });
  }
}

customElements.define('cenove-hodiny-card', CenoveHodinyCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: 'cenove-hodiny-card',
  name: 'Cenové hodiny',
  description: 'Živá simulace LED kroužku – cenový semafor a cenové hodiny',
});
console.info(`%c CENOVE-HODINY-CARD %c v${CH_VERSION} `, 'background:#2e7d32;color:#fff', 'background:#555;color:#fff');
