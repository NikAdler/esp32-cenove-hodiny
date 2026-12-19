# Cenový semafor + cenové hodiny (ESP32_20251208)

LED kroužek (24× WS2812B) řízený ESP32, který ukazuje cenu elektřiny ze spotu.
Střídá dva režimy s plynulým „dýcháním“ (ease-in-out přes sinus):

- **Semafor:** celý kroužek jednou barvou podle aktuální ceny. Přetok z FVE má přednost a svítí zeleně.
- **Cenové hodiny:** 12h ciferník, 24 LED po 30 min, LED na pozici 12 = 12:00/24:00. Každá LED má barvu ceny v daném čase. Aktuální pozice je označená bílou „ručičkou“ a rozsvícení probíhá oběhem po směru hodin.

Autor/uživatel: Dominik (HA na Raspberry Pi 4, HAOS, ESPHome Builder add-on). Komunikace česky, technické termíny anglicky, body číslovat (1.1, 1.2 …).

---

## 0. Struktura repozitáře

```
esphome/esp32-20251208.yaml      → /config/esphome/esp32-20251208.yaml
esphome/ring_preview.js          → /config/esphome/ring_preview.js
esphome/secrets.example.yaml     → vzor pro /config/esphome/secrets.yaml (hodnoty nejsou v repu)
homeassistant/template_sensors.yaml → obsah pro HA /config/template_sensors.yaml
homeassistant/www/cenove-hodiny-card.js → /config/www/cenove-hodiny-card.js (Lovelace karta)
```

Nasazení: v ESPHome Builderu EDIT → vložit YAML → INSTALL (Wirelessly); `ring_preview.js` nahrát přes File editor / Studio Code Server; po změně šablony v HA Nástroje pro vývojáře → YAML → Entity šablon → znovu načíst.

## 1. Soubory

| Soubor | Kde žije | Účel |
|---|---|---|
| `esp32-20251208.yaml` | `/config/esphome/` | Firmware ESPHome (ESP32 DevKit, `esp32dev`, framework **esp-idf**) |
| `ring_preview.js` | `/config/esphome/` (vedle YAML) | Vlastní JS vložený do web_server v3 přes `js_include`; živý náhled kroužku + graf cen |
| definice v `template_sensors.yaml` | HA `/config/` (`template: !include template_sensors.yaml`) | Template sensor `sensor.cenove_hodiny_predpoved` připravuje předpověď pro ESP |
| `secrets.yaml` | `/config/esphome/` | `esp32_20251208_api_key`, `esp32_20251208_ota_password`, `esp32_20251208_ap_password`, `wifi_ssid`, `wifi_password` |

Název zařízení `esp32-20251208` a ID entit **neměnit** (uživatel chce stabilní identifikátory).

---

## 2. Tok dat

```
GoodWe/Proteus (HA)                         HA template                          ESP32
sensor.goodwe_inverter_cena_spotreby ──► sensor.cenove_hodiny_predpoved ──► text_sensor "Předpověď (data)" → globals fc_prices/fc_start
   (state = cena teď, attr price_list)       "<epoch>;<p>,<p>,..."            sensor "Cena teď"
sensor.go_econtroller_grid_power ─────────────────────────────────────────► sensor "Výkon sítě"
HA time ──────────────────────────────────────────────────────────────────► time ha_time
```

### 2.1 Vstupní entity HA
- `sensor.goodwe_inverter_cena_spotreby` – celková cena odběru v Kč/kWh (spot + distribuce + poplatky + DPH). Atribut `price_list` = seznam `{start: ISO UTC 'Z', price_kwh}` po hodinách, typicky od dnešního rána do ~2 dnů.
- `sensor.go_econtroller_grid_power` – W, **+ = odběr ze sítě, − = dodávka do sítě**.

### 2.2 Formát předpovědi
`"<epoch začátku aktuální hodiny>;<cena>,<cena>,..."`, max. 24 hodnot se 2 desetinnými místy (~130 znaků, musí zůstat < 255 kvůli limitu stavu v HA). Hodnota s indexem `i` platí pro `[epoch + i*3600, +3600)`. Šablona bere hodiny, kde `start + 3600 > now`.

---

## 3. Logika (musí být shodná ve firmwaru i v `ring_preview.js`)

### 3.1 Barvy
- Škála `lo`–`hi`: buď **absolutní** (`Zelená do`, `Červená od`), nebo **relativní** (min/max cen v příštích 12 h, krok 30 min, s minimálním rozpětím `Relativní škála – min. rozpětí` kolem středu).
- `t = clamp((p-lo)/(hi-lo))`: zelená (0,255,0) → žlutooranžová (255,160,0) → červená (255,0,0).
- Semafor: pokud `grid < −Přetok pro zelený semafor` → čistá zelená, jinak barva aktuální ceny.

### 3.2 Cyklus „Střídat“ (ukotvený na reálný čas!)
```
pause = 200 ms; fi = fo = (trans_ms − pause)/2
segS = fi + hold_sem + fo + pause;  segC = fi + hold_clock + fo + pause
t = wall_clock_ms % (segS + segC)
```
Uvnitř segmentu: fade-in `sin(x·π/2)` → hold (1) → fade-out `cos(x·π/2)` → pauza (0). **Proč ne symetrický sinus (1−cos)/2:** WS2812 má 8 bitů a po gamma 2.8 jsou nejnižší úrovně hrubé (1/255 je ve tmě ještě vidět). Symetrická křivka u tmy zpomaluje, kroužek pak ~0,4 s prodlévá na nejnižším jasu a pak „skokem“ zhasne. sin/cos je u tmy nejrychlejší, takže tato fáze trvá jen ~0,15 s. (Opraveno 18. 12. 2026 podle pozorování na skutečném kroužku.)
**Podlaha jasu (18. 12. 2026, výchozí řešení):** ani zkrácení ve skutečnosti skok úplně neodstranilo. Proto přechod standardně neklesá do tmy, ale jen na `Jas v nádechu` (výchozí 40 % z jasu před gamma korekcí, což vypadá zhruba jako 8 % světla). Úroveň LED je `fl + (1 − fl) · env · sweep`. S podlahou se používá symetrický sinus (nejplynulejší). Hodnota 0 vrací původní chování: do tmy s křivkou sin/cos. Pauza 200 ms je při podlaze na podlaze, ne ve tmě. Hodiny se při rozsvěcení dál poznají podle oběhu. V režimu hodin se při fade-in navíc LED rozsvěcují oběhem: `f = clamp(sweep*N − d)`.
**Fáze se počítá z epoch času, ne z `millis()`**, aby náhled v prohlížeči (Date.now()) běžel synchronně s kroužkem. Firmware skládá `wall_ms` ze sekund z `ha_time` a zlomku z `millis()`.

### 3.3 Ciferník
`slot = 43200/N` (1800 s). `cur = sec12/slot`, kde `sec12` jsou sekundy od 0:00/12:00. Pozice `k` ukazuje čas `slot_start + ((k−cur+N)%N)*slot`. Bez ceny pro daný čas LED nesvítí. Fyzické mapování LED: `LED na pozici 12:00` (offset) + `Směr LED`.

**Natočení kroužku (rozhodnutí 15. 12. 2026):** střed každé diody leží uprostřed jejího 30min intervalu. Celé hodiny tedy padnou do **mezery** mezi diodami a každá hodina má symetrickou dvojici (např. 12:00–13:00 = diody 0 a 1, kolem pozice 12:30). Fyzicky to znamená pootočit kroužek při montáži o polovinu rozteče (7,5°), aby dvanáctka byla mezi dvěma diodami. Náhledy (`ring_preview.js`, karta) kreslí diodu `k` pod úhlem `(k + 0.5)/N`. Logika firmwaru se tím nemění.
Nastavení `LED na pozici 12:00` proto znamená **„první LED po 12:00“** a `Test montáže` rozsvítí tuto diodu bíle a další modře. Názvy entit jsem záměrně nepřejmenoval: změna jména v ESPHome mění object_id, tedy unique_id a entity_id v HA.

### 3.4 Priority stavů (efekt `addressable_lambda` "Cenové hodiny", 20 ms)
1. `Test montáže` → LED 12:00 bíle, další modře (`g_state` 5)
2. Bez API / bez času / cena NaN → pomalé bílé dýchání 5 s (`g_state` 0)
3. Noc (`Noc od`–`Noc do`, přes půlnoc OK; od == do = bez noci) → jen semafor v `Jas noc` (3)
4. Režim: Střídat / Jen semafor / Jen hodiny (1 semafor, 2 hodiny, 4 přechod)

`Stav kroužku` publikuje jen při změně. Když efekt 2 s nekreslí (`g_last_frame`), hlásí „Efekt neběží“.

---

## 4. Nastavení (template number/select, `restore_value: true`)
Barvy a prahy: `Barevná škála`, `Zelená do` (7.0), `Červená od` (10.0), `Relativní škála – min. rozpětí` (1.5), `Přetok pro zelený semafor` (300 W).
Animace: `Režim zobrazení`, `Doba semaforu` (10 s), `Doba hodin` (10 s), `Délka přechodu (dýchání)` (3000 ms), `Ručička – podíl bílé` (50 %), `Jas v nádechu (0 = do tmy)` (40 %).
Jas a noc: `Jas den` (50 %), `Jas noc (0 = vypnuto)` (8 %), `Noc od` (22), `Noc do` (6).
Montáž: `LED na pozici 12:00` (0), `Směr LED` (*Normální* / *Obrácený*; popisuje číslování diod na kroužku, ne směr animace, ta běží vždy po směru hodin. Uživatelův kroužek potřebuje *Obrácený*. Volby se do 19. 12. 2026 jmenovaly „Po směru hodin“ / „Proti směru hodin“, což mátlo; uložený index zůstal), `Test montáže (LED 12:00 bíle)`: bílá = první LED po 12:00, modrá = následující po směru hodin. Správné nastavení: modrá je vpravo od bílé. `Test RGB (duha)` (od 19. 12. 2026): duha obíhá po směru hodin, 1 otáčka za 3 s, jas podle `Jas den`. Testy se navzájem vypínají. Náhledy (ESP UI i karta) ho zobrazují také.

UI je ve web_server v3 se `sorting_groups`: Stav, Barvy a prahy, Animace, Jas a noční režim, Montáž kroužku, Systém. **`local: false` je povinné**: s `local: true` ESPHome (ověřeno na 2026.11) servíruje předpřipravený index z `server_index_v3.h`, který `/0.js` neobsahuje, takže `js_include` se tiše ignoruje. Důsledek: standardní část UI se stahuje z CDN ESPHome a prohlížeč potřebuje internet. Karta s náhledem se načítá z ESP.

---

## 5. `ring_preview.js` – jak funguje
- web_server ho servíruje jako `/0.js` (`<script type=module>` před `<esp-app>`). Skript vloží kartu **před** `<esp-app>` a standardní UI zůstává pod ní.
- Otevírá vlastní `EventSource('/events')` a poslouchá událost `state`. JSON obsahuje `id` ve tvaru **`<domain>/<entity name>`** (ESPHome 2026.x adresuje entity jménem, ne object_id), dále `value` a `state`. Light posílá `state: "ON"/"OFF"`, switch `value: bool`, number `value` jako string.
- Seznam jmen entit je v objektu `E` na začátku souboru. **Při přejmenování entity v YAML je nutné upravit i `E`.**
- Entita `Předpověď (data)` má `disabled_by_default: true`. Nesmí být `internal`, jinak se do `/events` neposílá.
- Náhled ukazuje barvy v plném jasu, `Jas den` ignoruje. Graf 24 h se překresluje každých 5 s.

---

## 5a. Lovelace karta `cenove-hodiny-card`
Stejná simulace kroužku jako `ring_preview.js`, ale jako karta do dashboardu HA. Nepotřebuje přístup k ESP ani internet.
- **Data:** bere přímo z HA. Cenu a předpověď z `sensor.goodwe_inverter_cena_spotreby` (atribut `price_list`, mapa hodina → cena), síť z `sensor.go_econtroller_grid_power`. Nastavení čte z entit zařízení, které hledá podle `friendly_name` = `"<device_name> <název entity>"` (seznam `CH_NAMES`). Záložně hledá podle konce jména a `entity_id` obsahujícího název zařízení.
- **Instalace:** soubor do `/config/www/`. Pak Nastavení → Ovládací panely → ⋮ → Zdroje (vyžaduje Pokročilý režim v profilu) → přidat `/local/cenove-hodiny-card.js?v=1.3.0` jako *JavaScript modul*. Po každé změně souboru zvýšit `?v=`.
- **Konfigurace karty:**
  ```yaml
  type: custom:cenove-hodiny-card
  # volitelné (vše jde nastavit i ve vizuálním editoru karty):
  # layout: auto | horizontal | vertical    (auto: pod 440 px šířky se kroužek dá nad údaje)
  # ring_size: 0                            (px, 0 = podle šířky karty, 130–260 px)
  # show_tiles: true, show_chart: true
  # device_name: ESP32_20251208, price_entity: …, grid_entity: …
  ```
- **Velikost (v1.1.0):** obsah se přizpůsobuje šířce karty přes CSS container queries. V zobrazení *Sekce* má karta `getGridOptions` (výchozí 12 × 5, minimum 4 × 3), takže jde zvětšovat a zmenšovat v editoru na kartě *Rozvržení*. Vizuální editor generuje HA ze `getConfigForm()`.
- Když nenajde entity zařízení, ukáže varování a použije výchozí hodnoty. Když je ESP nedostupné, dlaždice Stav ukáže „ESP offline“.
- **Logika je teď na třech místech:** firmware (C++), `ring_preview.js` a `cenove-hodiny-card.js`. Při změně chování upravit všechna tři.

## 6. Hardware
- **Deska:** ESP32-DevKitV1, 30 pinů, micro-USB, převodník CH9102.
- **Kroužek:** WS2812B, 24 LED, montovaný pootočený o 7,5° (viz 3.3).
- **Napájení (rozhodnutí 15. 12. 2026):** nabíječka 5 V (aspoň 1 A, nejlépe 2 A) do **micro-USB na desce**. Kroužek se napájí z pinu **VIN**, kde je USB 5 V za ochrannou diodou, tedy ~4,7 V. Cesta přes desku snese ~1 A, proto firmware obsahuje **proudový omezovač**: každý snímek odhadne odběr LED (20 mA na kanál + 1 mA klid/LED, z hodnot **po** gamma korekci 2.8, tedy reálný odběr; ztlumení se přepočítá zpět přes 1/2.8) a při překročení `led_max_ma` (substitution, 600 mA) celý snímek úměrně ztlumí. ESP (~250 mA) + LED ≤ 600 mA ≈ 850 mA < 1 A. Odhad je vidět v diagnostické entitě `Odhad odběru LED`.
- **Převodník úrovní 74HCT125** (DIP-14, koupeno v GM Electronic). Obousměrné převodníky s BSS138 (např. Laskakit LA161006) na WS2812 **nefungují spolehlivě** (pomalé hrany). Laskakit 74HCT125 nevede.

| Odkud | Kam |
|---|---|
| ESP VIN | kroužek 5V, 74HCT125 pin 14 (VCC) |
| ESP GND | kroužek GND, 74HCT125 pin 7 |
| ESP D16 (RX2) = GPIO16 | 74HCT125 pin 2 (1A) |
| 74HCT125 pin 3 (1Y) | 330 Ω → kroužek DIN |
| 74HCT125 pin 1 (1OE) | GND (kanál zapnut) |
| 74HCT125 piny 4, 10, 13 (OE) | VCC (nepoužité kanály vypnuty) |
| 74HCT125 piny 5, 9, 12 (vstupy) | GND (aby nekmitaly) |
| 1000 µF / 16 V (AISHI) | mezi 5V a GND u kroužku, pruh (−) na GND |

- `esp32_rmt_led_strip`, `chipset: WS2812`, `channel_colors: GRB` (`rgb_order` je od 2026.x deprecated).

---

## 7. Známé problémy a poučení
- **Zaseknutý „Přechod“ / „Efekt neběží“:** světlo `Kroužek` bylo vypnuto a zapnuto bez efektu, nebo je zapnutý `Test montáže`, nebo jsou divné hodnoty dob. Pomůže restart (on_boot zapne efekt), nebo ručně zvolit efekt „Cenové hodiny“.
- **„Nejlevnější hodina“ = „–“:** ESP nedostává `sensor.cenove_hodiny_predpoved`. Zkontrolovat template v HA a reload Template entities.
- Plnou kompilaci nebylo možné ověřit v cloudovém prostředí (blokované stahování ESP-IDF). YAML prošel `esphome config` (2026.11.3) a JS byl testován v Chromiu proti mock `/events`. Ověřeno v provozu (log 15. 12. 2026): cyklus 10/3/10/3 s, předpověď 24 h, nejlevnější hodina správně.
- **Platforma `homeassistant` má `internal: true` jako výchozí**, i když má entita `name:`. Interní entity se neposílají do `/events`, takže je náhled neviděl: „Cena teď“ a „Síť“ byly prázdné a kroužek šedý. U `grid_power`, `price_now` a `forecast_raw` je proto `internal: false`.
- **`js_include` + `local: true` nefunguje** (viz kap. 4) – první nasazení skončilo „vidím klasické rozhraní“. Pokud by bylo potřeba UI plně offline, je nutné napsat vlastní kompletní frontend (`js_url: ""` + vlastní ovládání nastavení v `ring_preview.js`).
- OTA používá heslo (ESPHome doporučuje `encryption`). Ponecháno kvůli kompatibilitě, k možné změně později.

## 8. Možné další kroky
- Zvážit vlastní barvu pro přetok FVE (odlišit od „levné“ zelené).
- Světelné čidlo pro automatický noční jas místo pevných hodin.
- Tlačítko: na pár sekund ukázat nejlevnější okno.
