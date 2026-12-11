/* ============================================================
   Casa inteligente · lógica de la página
   Firebase Realtime Database + autenticación anónima
   ============================================================ */
(() => {
  'use strict';

  // ---------- Configuración de Firebase ----------
  const firebaseConfig = {
    apiKey: 'AIzaSyA6Rpsygq8C8hK3WOp8746w-Vt9awQsXhg',
    authDomain: 'casa-inteligente-b120b.firebaseapp.com',
    databaseURL: 'https://casa-inteligente-b120b-default-rtdb.firebaseio.com',
    projectId: 'casa-inteligente-b120b'
  };

  const ONLINE_MS = 15000;          // si el último ping tiene más de 15 s, la maqueta se considera sin señal
  const UMBRAL_HUMO_DEF = 1800;
  const UMBRAL_OSCURO_DEF = 3700;

  // ---------- Utilidades ----------
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const isNum = v => typeof v === 'number' && isFinite(v);
  const num = (v, d = 0) => (isNum(v) ? v : d);
  const fmt = (v, dec = 0) => (isNum(v) ? v.toFixed(dec) : '--');
  const pct = (v, max) => Math.max(0, Math.min(100, (num(v) / max) * 100));
  const setText = (sel, t) => { const el = typeof sel === 'string' ? $(sel) : sel; if (el && el.textContent !== t) el.textContent = t; };
  const setTone = (el, tone) => { if (el) el.dataset.tone = tone || ''; };
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* sin almacenamiento */ } }
  };

  function ago(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h} h`;
    return `${Math.floor(h / 24)} d`;
  }
  function uptime(s) {
    if (!isNum(s)) return '--';
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    if (d) return `${d} d ${h} h`;
    if (h) return `${h} h ${m} min`;
    return `${m} min`;
  }
  function clock(ts, full) {
    if (!isNum(ts)) return '';
    const o = { hour: '2-digit', minute: '2-digit', second: '2-digit' };
    if (full) { o.day = '2-digit'; o.month = '2-digit'; }
    return new Date(ts).toLocaleString('es-PE', o);
  }

  // ---------- Datos de la casa ----------
  const LEDS = [
    { key: 'sala',       est: 'luz_sala',       name: 'Sala',       led: 'LED amarillo', pin: 'P27', color: '--c-sala' },
    { key: 'cocina',     est: 'luz_cocina',     name: 'Cocina',     led: 'LED verde',    pin: 'P33', color: '--c-cocina' },
    { key: 'dormitorio', est: 'luz_dormitorio', name: 'Dormitorio', led: 'LED naranja',  pin: 'P25', color: '--c-dorm', auto: 'por oscuridad' },
    { key: 'bano',       est: 'luz_bano',       name: 'Baño',       led: 'LED azul',     pin: 'P32', color: '--c-bano', auto: 'por presencia' }
  ];

  const ESCENAS = [
    { icon: '🏠', name: 'Llegué a casa', desc: 'Sala y cocina encendidas, puerta abierta',
      patch: { sala: true, cocina: true, dormitorio: false, bano: false, puerta: true, modo_auto: false } },
    { icon: '🌙', name: 'Buenas noches', desc: 'Luces apagadas, puerta cerrada, modo automático',
      patch: { sala: false, cocina: false, dormitorio: false, bano: false, puerta: false, modo_auto: true } },
    { icon: '🚶', name: 'Salir de casa', desc: 'Todo apagado y puerta cerrada',
      patch: { sala: false, cocina: false, dormitorio: false, bano: false, puerta: false, modo_auto: false } },
    { icon: '💡', name: 'Todo encendido', desc: 'Las cuatro luces en modo manual',
      patch: { sala: true, cocina: true, dormitorio: true, bano: true, modo_auto: false } }
  ];

  const EQUIPO = [
    { icon: 'ic-esp', name: 'ESP32 DevKit', where: 'Toda la casa', pin: 'USB 5 V',
      desc: 'Cerebro de la maqueta: lee sensores, maneja salidas y sincroniza con Firebase por WiFi.' },
    { icon: 'ic-pir', name: 'Sensor PIR HC-SR501', where: 'Baño', pin: 'P14',
      desc: 'Detecta movimiento. En modo automático enciende la luz del baño 10 s.' },
    { icon: 'ic-mq2', name: 'Sensor MQ-2', where: 'Cocina', pin: 'P34 (divisor 10k + 10k)',
      desc: 'Mide humo y gas. Si supera el umbral dispara el zumbador y el LED rojo.' },
    { icon: 'ic-dht', name: 'Sensor DHT22', where: 'Dormitorio', pin: 'P4',
      desc: 'Temperatura y humedad relativa del ambiente.' },
    { icon: 'ic-ldr', name: 'Módulo LDR', where: 'Dormitorio', pin: 'P35',
      desc: 'Mide la luz ambiente. En modo automático enciende el dormitorio al oscurecer.' },
    { icon: 'ic-servo', name: 'Servomotor SG90', where: 'Sala · puerta', pin: 'P18',
      desc: 'Abre la puerta a 90° y la cierra a 0°. Se abre sola con humo en modo automático.' },
    { icon: 'ic-buzzer', name: 'Zumbador activo', where: 'Cocina', pin: 'P23',
      desc: 'Alarma sonora de humo. Pita 300 ms sí / 300 ms no junto al LED rojo.' },
    { icon: 'ic-led', name: 'LED amarillo', where: 'Sala', pin: 'P27', color: '--c-sala', led: 'sala',
      desc: 'Iluminación de la sala, siempre manual.' },
    { icon: 'ic-led', name: 'LED verde', where: 'Cocina', pin: 'P33', color: '--c-cocina', led: 'cocina',
      desc: 'Iluminación de la cocina, siempre manual.' },
    { icon: 'ic-led', name: 'LED naranja', where: 'Dormitorio', pin: 'P25', color: '--c-dorm', led: 'dormitorio',
      desc: 'Iluminación del dormitorio. Manual, o automático según la luz.' },
    { icon: 'ic-led', name: 'LED azul', where: 'Baño', pin: 'P32', color: '--c-bano', led: 'bano',
      desc: 'Iluminación del baño. Manual, o automático según presencia.' },
    { icon: 'ic-led', name: 'LED rojo de alerta', where: 'Cocina', pin: 'P26', color: '--c-alerta', led: 'alerta',
      desc: 'Parpadea junto al zumbador cuando hay humo.' }
  ];

  // ---------- Estado local ----------
  const S = { estado: {}, control: {}, hist: [], eventos: [], offset: 0, nube: false, soundOn: false, tab: 'clima' };

  // ---------- Firebase ----------
  let db = null, auth = null, refs = null;
  if (typeof firebase === 'undefined') {
    document.addEventListener('DOMContentLoaded', () => toast('No se pudo cargar Firebase. Revisa tu conexión a internet.', 'err'));
  } else {
    firebase.initializeApp(firebaseConfig);
    auth = firebase.auth();
    db = firebase.database();
    refs = {
      estado: db.ref('casa/estado'),
      control: db.ref('casa/control'),
      hist: db.ref('casa/historial').orderByKey().limitToLast(120),
      eventos: db.ref('casa/eventos').orderByKey().limitToLast(25)
    };
  }

  function setControl(patch, okMsg) {
    if (!db) return Promise.resolve();
    return db.ref('casa/control').update(patch)
      .then(() => { if (okMsg) toast(okMsg); })
      .catch(err => toast('No se pudo enviar: ' + err.message, 'err'));
  }

  const nowServer = () => Date.now() + S.offset;
  function isOnline() {
    const p = S.estado && S.estado.ultimo_ping;
    return isNum(p) && (nowServer() - p) < ONLINE_MS;
  }

  // ---------- Avisos ----------
  function toast(msg, tone) {
    const box = $('#toasts');
    if (!box) return;
    const t = document.createElement('div');
    t.className = 'toast' + (tone === 'err' ? ' err' : '');
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 350); }, 2800);
  }

  // ---------- Construcción de listas ----------
  function buildControls() {
    $('#controls-list').innerHTML = LEDS.map(l => `
      <div class="row" data-row="${l.key}" style="--c:var(${l.color})">
        <span class="dot"></span>
        <div class="row-t"><b>Luz de ${l.name.toLowerCase()}</b><small>${l.led} · ${l.pin}${l.auto ? ' · automática ' + l.auto : ' · siempre manual'}</small></div>
        <span class="tag-auto hidden" data-auto="${l.key}">AUTO</span>
        <label class="switch"><input type="checkbox" data-ctrl="${l.key}" aria-label="Luz de ${l.name}"><span></span></label>
      </div>`).join('');

    $('#legend').innerHTML = LEDS.map(l => `
      <span class="lg" data-lg="${l.key}" style="--c:var(${l.color})"><i></i>${l.name} <small>${l.led.replace('LED ', '')}</small></span>`).join('') +
      `<span class="lg" data-lg="alerta" style="--c:var(--c-alerta)"><i></i>Alerta <small>rojo</small></span>`;

    $('#scenes').innerHTML = ESCENAS.map((s, i) => `
      <button class="scene" data-scene="${i}"><span class="s-ic">${s.icon}</span><b>${s.name}</b><small>${s.desc}</small></button>`).join('');

    $('#equipo').innerHTML = EQUIPO.map((q, i) => `
      <article class="eq" data-eq="${i}">
        <div class="eq-ic" style="${q.color ? 'color:var(' + q.color + ')' : ''}"><svg viewBox="0 0 48 48"><use href="#${q.icon}"/></svg></div>
        <div class="eq-b">
          <h4>${q.name}</h4>
          <p class="eq-w">${q.where} · <code>${q.pin}</code></p>
          <p class="eq-d">${q.desc}</p>
          <span class="badge" data-st>--</span>
        </div>
      </article>`).join('');
  }

  // ---------- Dibujo principal ----------
  function lightOn(l) {
    const e = S.estado;
    return typeof e[l.est] === 'boolean' ? e[l.est] : !!S.control[l.key];
  }
  function umbrales() {
    return {
      humo: num(S.control.umbral_humo, num(S.estado.umbral_humo, UMBRAL_HUMO_DEF)),
      luz: num(S.control.umbral_oscuro, num(S.estado.umbral_oscuro, UMBRAL_OSCURO_DEF))
    };
  }

  function render() {
    const e = S.estado || {}, c = S.control || {};
    const online = isOnline();
    const hasData = isNum(e.ultimo_ping);
    const auto = !!c.modo_auto;
    const um = umbrales();
    const alerta = online && !!e.alerta_humo;
    const silenciada = !!e.silenciada;
    const oscuro = typeof e.oscuro === 'boolean' ? e.oscuro : num(e.luz_ambiente) > um.luz;
    const puertaAb = typeof e.puerta_abierta === 'boolean' ? e.puerta_abierta : !!c.puerta;

    document.body.classList.toggle('offline', !online);

    // Chips de conexión
    setTone($('#chip-nube'), S.nube ? 'ok' : 'bad');
    setText('#chip-nube span', S.nube ? 'Nube conectada' : 'Sin nube');
    setTone($('#chip-casa'), online ? 'ok' : (hasData ? 'warn' : 'bad'));
    setText('#chip-casa-t', online ? 'Maqueta en línea'
      : hasData ? `Maqueta sin señal · hace ${ago(nowServer() - e.ultimo_ping)}` : 'Maqueta sin datos');

    // Casa
    $('#house').classList.toggle('night', hasData && oscuro);
    LEDS.forEach(l => {
      const on = lightOn(l);
      $('#room-' + l.key).classList.toggle('on', on);
      const lg = $(`[data-lg="${l.key}"]`); if (lg) lg.classList.toggle('on', on);
      const row = $(`[data-row="${l.key}"]`);
      row.classList.toggle('on', on);
      const locked = auto && !!l.auto;
      row.classList.toggle('locked', locked);
      $(`[data-auto="${l.key}"]`).classList.toggle('hidden', !locked);
      const inp = $(`[data-ctrl="${l.key}"]`); if (inp) inp.checked = !!c[l.key];
    });
    $('#room-cocina').classList.toggle('alert-on', alerta);
    $('#room-cocina').classList.toggle('sounding', online && !!e.zumbador_activo);
    $('#room-bano').classList.toggle('presence', online && !!e.presencia_bano);
    $('#room-sala').classList.toggle('door-open', puertaAb);
    const lgA = $('[data-lg="alerta"]'); if (lgA) lgA.classList.toggle('on', alerta);
    setText('#house-note', auto ? 'Modo automático: dormitorio y baño se controlan solos' : 'Toca una lámpara para encenderla');

    // Valores sobre los componentes
    setText('#v-dht', `${fmt(e.temperatura, 1)} °C`);
    setText('#v-dht2', `${fmt(e.humedad)} % HR`);
    setText('#v-ldr', fmt(e.luz_ambiente));
    setText('#v-ldr2', hasData ? (oscuro ? 'Oscuro' : 'Claro') : '--');
    setText('#v-pir', hasData ? (e.presencia_bano ? 'Presencia' : 'Vacío') : '--');
    setText('#v-mq2', fmt(e.humo));
    setText('#v-mq22', !hasData ? '--' : e.calentando ? 'Calentando' : alerta ? '¡HUMO!' : 'Aire limpio');
    setText('#v-servo', hasData || c.puerta !== undefined ? (puertaAb ? 'Abierta' : 'Cerrada') : '--');
    setText('#v-servo2', puertaAb ? '90° · P18' : '0° · P18');

    // Zumbador
    let st = 'En reposo', tone = 'ok', sub = 'El zumbador (P23) y el LED rojo (P26) pitan juntos cuando el MQ-2 detecta humo.';
    if (!online) { st = hasData ? 'Sin señal' : 'Sin datos'; tone = 'warn'; sub = 'No hay conexión con la maqueta: la alarma local sigue funcionando en la placa.'; }
    else if (e.calentando) { st = 'Sensor calentando'; tone = 'warn'; sub = 'El MQ-2 necesita ~60 s para estabilizarse tras encender la placa.'; }
    else if (e.zumbador_activo) { st = e.alerta_humo ? '¡Sonando!' : 'Prueba en curso'; tone = 'bad'; sub = e.alerta_humo ? 'Hay humo en la cocina. Puedes silenciar el zumbador; el LED rojo seguirá parpadeando.' : 'Probando zumbador y LED rojo durante 3 segundos.'; }
    else if (e.alerta_humo && silenciada) { st = 'Silenciado'; tone = 'warn'; sub = 'Zumbador silenciado. El LED rojo sigue avisando mientras haya humo.'; }
    $('#alarm').classList.toggle('sounding', online && !!e.zumbador_activo);
    $('#alarm').dataset.tone = tone;
    setText('#alarm-status', st);
    setText('#alarm-sub', sub);
    $('#btn-silenciar').disabled = !(alerta && !silenciada);
    setText('#btn-silenciar', silenciada && alerta ? 'Zumbador silenciado' : 'Silenciar zumbador');
    $('#btn-test').disabled = !online;
    setText('#v-buz', !hasData ? '--' : e.zumbador_activo ? 'Sonando' : silenciada ? 'Silenciado' : 'Reposo');
    setText('#v-led-alerta', !hasData ? '--' : alerta ? 'Alerta' : 'Apagado');

    // Banner
    $('#alert-banner').classList.toggle('hidden', !alerta);
    if (alerta) {
      setText('#alert-sub', `Lectura del MQ-2: ${fmt(e.humo)} (umbral ${um.humo}) · ${silenciada ? 'zumbador silenciado' : 'zumbador sonando'}`);
      $('#ab-silenciar').disabled = silenciada;
      $('#ab-puerta').disabled = puertaAb;
      setText('#ab-puerta', puertaAb ? 'Puerta abierta' : 'Abrir puerta');
    }
    syncSound(alerta && !silenciada);

    // Tarjetas de datos
    setText('#kv-temp', fmt(e.temperatura, 1));
    setText('#kv-hum', fmt(e.humedad));
    setText('#kv-humo', fmt(e.humo));
    setText('#kv-luz', fmt(e.luz_ambiente));
    $('#km-temp').style.setProperty('--v', pct(e.temperatura, 50) + '%');
    $('#km-hum').style.setProperty('--v', pct(e.humedad, 100) + '%');
    $('#km-humo').style.setProperty('--v', pct(e.humo, 4095) + '%');
    $('#km-humo').style.setProperty('--t', pct(um.humo, 4095) + '%');
    $('#km-luz').style.setProperty('--v', pct(e.luz_ambiente, 4095) + '%');
    $('#km-luz').style.setProperty('--t', pct(um.luz, 4095) + '%');
    $('#kpi-humo').classList.toggle('bad', alerta);
    const sh = $('#ks-humo');
    sh.textContent = !hasData ? '--' : e.calentando ? 'Calentando' : alerta ? 'Alerta' : 'Seguro';
    setTone(sh, !hasData ? '' : e.calentando ? 'warn' : alerta ? 'bad' : 'ok');
    const sl = $('#ks-luz');
    sl.textContent = hasData ? (oscuro ? 'Oscuro' : 'Claro') : '--';
    setTone(sl, hasData ? (oscuro ? 'warn' : 'ok') : '');

    // Pastillas
    const pB = $('#pill-bano'); setTone(pB, e.presencia_bano ? 'ok' : ''); setText('#pill-bano span', `Baño · ${e.presencia_bano ? 'presencia' : 'vacío'}`);
    const pP = $('#pill-puerta'); setTone(pP, puertaAb ? 'warn' : 'ok'); setText('#pill-puerta span', `Puerta · ${puertaAb ? 'abierta' : 'cerrada'}`);
    const pM = $('#pill-modo'); setTone(pM, auto ? 'ok' : ''); setText('#pill-modo span', `Modo · ${auto ? 'automático' : 'manual'}`);
    const pW = $('#pill-wifi');
    setTone(pW, !isNum(e.rssi) ? '' : e.rssi > -67 ? 'ok' : e.rssi > -80 ? 'warn' : 'bad');
    setText('#pill-wifi span', isNum(e.rssi) ? `WiFi · ${e.rssi} dBm` : 'WiFi · --');
    setText('#pill-up span', `Activo · ${uptime(e.uptime_s)}`);

    // Interruptores de puerta y modo
    const ip = $('[data-ctrl="puerta"]'); if (ip) ip.checked = !!c.puerta;
    const ia = $('[data-ctrl="modo_auto"]'); if (ia) ia.checked = auto;
    $('#row-puerta').classList.toggle('on', puertaAb);

    // Calibración
    setText('#c-humo-now', fmt(e.humo));
    setText('#c-luz-now', fmt(e.luz_ambiente));
    const rh = $('#r-humo'), rl = $('#r-luz');
    if (document.activeElement !== rh) { rh.value = um.humo; setText('#o-humo', String(um.humo)); }
    if (document.activeElement !== rl) { rl.value = um.luz; setText('#o-luz', String(um.luz)); }

    renderEquipo(e, c, { online, hasData, alerta, silenciada, oscuro, puertaAb });
  }

  function renderEquipo(e, c, f) {
    const R = (text, tone) => ({ text, tone });
    const ledSt = key => {
      const l = LEDS.find(x => x.key === key);
      const on = lightOn(l);
      const byAuto = !!c.modo_auto && !!l.auto;
      return R(`${on ? 'Encendido' : 'Apagado'}${byAuto ? ' · auto' : ''}`, on ? 'ok' : '');
    };
    const status = [
      () => f.online ? R(`En línea${isNum(e.rssi) ? ' · ' + e.rssi + ' dBm' : ''}`, 'ok') : R(f.hasData ? 'Sin señal' : 'Sin datos', 'warn'),
      () => !f.hasData ? R('--', '') : e.presencia_bano ? R('Presencia detectada', 'ok') : R('Sin movimiento', ''),
      () => !f.hasData ? R('--', '') : e.calentando ? R(`Calentando · ${fmt(e.humo)}`, 'warn') : f.alerta ? R(`¡Humo! · ${fmt(e.humo)}`, 'bad') : R(`Aire limpio · ${fmt(e.humo)}`, 'ok'),
      () => !f.hasData ? R('--', '') : R(`${fmt(e.temperatura, 1)} °C · ${fmt(e.humedad)} %`, 'ok'),
      () => !f.hasData ? R('--', '') : R(`${fmt(e.luz_ambiente)} · ${f.oscuro ? 'Oscuro' : 'Claro'}`, ''),
      () => R(f.puertaAb ? 'Puerta abierta · 90°' : 'Puerta cerrada · 0°', f.puertaAb ? 'warn' : 'ok'),
      () => !f.hasData ? R('--', '') : e.zumbador_activo ? R('Sonando', 'bad') : f.silenciada ? R('Silenciado', 'warn') : R('En reposo', 'ok'),
      () => ledSt('sala'), () => ledSt('cocina'), () => ledSt('dormitorio'), () => ledSt('bano'),
      () => f.alerta ? R('Parpadeando', 'bad') : R('Apagado', '')
    ];
    $$('.eq').forEach((card, i) => {
      const s = status[i]();
      const b = $('[data-st]', card);
      setText(b, s.text);
      setTone(b, s.tone);
    });
  }

  // ---------- Bitácora ----------
  const EV_ICON = { alerta: '🔥', ok: '✅', puerta: '🚪', modo: '⚙️', test: '🔔', info: 'ℹ️' };
  function renderEventos() {
    const ul = $('#events');
    if (!S.eventos.length) { ul.innerHTML = '<li class="empty">Sin eventos todavía</li>'; setText('#ev-count', ''); return; }
    ul.innerHTML = S.eventos.map(ev => `
      <li class="t-${esc(ev.tipo)}"><span class="e-ic">${EV_ICON[ev.tipo] || '•'}</span>
        <span class="e-m">${esc(ev.msg)}<span class="e-t">${clock(ev.ts, true)}</span></span></li>`).join('');
    setText('#ev-count', `Últimos ${S.eventos.length}`);
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])); }

  // ---------- Gráfico ----------
  let chart = null;
  const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  function makeChart() {
    const canvas = $('#chart');
    if (!window.Chart || !canvas) { setText('#hist-note', 'No se pudo cargar la librería de gráficos (revisa tu conexión a internet).'); return; }
    if (chart) { chart.destroy(); chart = null; }

    const d = S.hist;
    const labels = d.map(r => clock(r.timestamp).slice(0, 5));
    const grid = cssVar('--border'), tick = cssVar('--muted');
    const line = (label, data, color, extra) => Object.assign({
      label, data, borderColor: color, backgroundColor: color + '22', borderWidth: 2.2,
      pointRadius: 0, pointHoverRadius: 4, tension: .35, spanGaps: true
    }, extra || {});

    let datasets, scales;
    if (S.tab === 'clima') {
      datasets = [
        line('Temperatura (°C)', d.map(r => r.temperatura), cssVar('--c-dorm'), { yAxisID: 'y', fill: true }),
        line('Humedad (%)', d.map(r => r.humedad), cssVar('--c-bano'), { yAxisID: 'y1' })
      ];
      scales = {
        y: { position: 'left', grid: { color: grid }, ticks: { color: tick }, title: { display: true, text: '°C', color: tick } },
        y1: { position: 'right', grid: { drawOnChartArea: false }, ticks: { color: tick }, title: { display: true, text: '%', color: tick }, min: 0, max: 100 }
      };
    } else {
      const u = umbrales().humo;
      datasets = [
        line('Humo (MQ-2)', d.map(r => r.humo), cssVar('--c-alerta'), { fill: true }),
        line('Luz (LDR)', d.map(r => r.luz_ambiente), cssVar('--c-sala')),
        line('Umbral de humo', d.map(() => u), tick, { borderDash: [6, 6], borderWidth: 1.4, backgroundColor: 'transparent' })
      ];
      scales = { y: { min: 0, max: 4095, grid: { color: grid }, ticks: { color: tick } } };
    }
    scales.x = { grid: { display: false }, ticks: { color: tick, maxTicksLimit: 8, maxRotation: 0 } };

    Chart.defaults.font.family = "'Inter', system-ui, sans-serif";
    chart = new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: { labels, datasets },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { labels: { color: tick, usePointStyle: true, boxWidth: 8 } } },
        scales
      }
    });

    const n = d.length;
    const last = n ? clock(d[n - 1].timestamp) : '';
    setText('#hist-note', n ? `${n} registros · uno cada 30 s · último a las ${last}` : 'Aún no hay historial guardado.');
  }

  // ---------- Sonido de alerta en la web ----------
  let audioCtx = null, beepTimer = null;
  function beep() {
    if (!audioCtx) return;
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'square'; o.frequency.value = 880; g.gain.value = 0.035;
    o.connect(g); g.connect(audioCtx.destination);
    o.start(); o.stop(audioCtx.currentTime + 0.25);
  }
  function syncSound(should) {
    const play = should && S.soundOn;
    if (play && !beepTimer) beepTimer = setInterval(beep, 600);
    else if (!play && beepTimer) { clearInterval(beepTimer); beepTimer = null; }
  }

  // ---------- Tema ----------
  function applyTheme(t) {
    document.documentElement.dataset.theme = t;
    const m = document.querySelector('meta[name="theme-color"]');
    if (m) m.content = t === 'dark' ? '#090d1b' : '#eef2fb';
    store.set('theme', t);
    makeChart();
  }

  // ---------- Eventos de la interfaz ----------
  function bindUI() {
    // Interruptores
    document.addEventListener('change', ev => {
      const el = ev.target.closest('[data-ctrl]');
      if (!el) return;
      const key = el.dataset.ctrl;
      const names = { sala: 'Luz de la sala', cocina: 'Luz de la cocina', dormitorio: 'Luz del dormitorio', bano: 'Luz del baño', puerta: 'Puerta', modo_auto: 'Modo automático' };
      setControl({ [key]: el.checked }, `${names[key] || key}: ${key === 'puerta' ? (el.checked ? 'abriendo' : 'cerrando') : (el.checked ? 'activado' : 'desactivado')}`);
    });

    // Lámparas de la casa
    const toggleLamp = el => {
      const key = el.dataset.toggle;
      const l = LEDS.find(x => x.key === key);
      if (S.control.modo_auto && l.auto) { toast(`${l.name}: está en modo automático ${l.auto}`); return; }
      setControl({ [key]: !S.control[key] });
    };
    $$('.lamp').forEach(el => {
      el.addEventListener('click', () => toggleLamp(el));
      el.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggleLamp(el); } });
    });

    // Luces: todas
    $('#q-on').addEventListener('click', () => setControl({ sala: true, cocina: true, dormitorio: true, bano: true, modo_auto: false }, 'Luces encendidas'));
    $('#q-off').addEventListener('click', () => setControl({ sala: false, cocina: false, dormitorio: false, bano: false, modo_auto: false }, 'Luces apagadas'));

    // Escenas
    $('#scenes').addEventListener('click', ev => {
      const b = ev.target.closest('[data-scene]');
      if (!b) return;
      const s = ESCENAS[+b.dataset.scene];
      setControl(s.patch, `Escena: ${s.name}`);
    });

    // Zumbador
    const silenciar = () => setControl({ silenciar: true }, 'Zumbador silenciado');
    $('#btn-silenciar').addEventListener('click', silenciar);
    $('#ab-silenciar').addEventListener('click', silenciar);
    $('#ab-puerta').addEventListener('click', () => setControl({ puerta: true }, 'Abriendo la puerta'));
    $('#btn-test').addEventListener('click', () => setControl({ test_alarma: true }, 'Probando el zumbador…'));

    // Calibración
    const rh = $('#r-humo'), rl = $('#r-luz');
    rh.addEventListener('input', () => setText('#o-humo', rh.value));
    rl.addEventListener('input', () => setText('#o-luz', rl.value));
    rh.addEventListener('change', () => setControl({ umbral_humo: +rh.value }, `Umbral de humo: ${rh.value}`));
    rl.addEventListener('change', () => setControl({ umbral_oscuro: +rl.value }, `Umbral de oscuridad: ${rl.value}`));
    $('#btn-calib-reset').addEventListener('click', () => setControl({ umbral_humo: UMBRAL_HUMO_DEF, umbral_oscuro: UMBRAL_OSCURO_DEF }, 'Umbrales restablecidos'));

    // Pestañas del gráfico
    $$('.tab').forEach(t => t.addEventListener('click', () => {
      S.tab = t.dataset.tab;
      $$('.tab').forEach(x => x.classList.toggle('active', x === t));
      makeChart();
    }));

    // Tema y sonido
    $('#btn-theme').addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
    $('#btn-sound').addEventListener('click', () => {
      S.soundOn = !S.soundOn;
      $('#btn-sound').setAttribute('aria-pressed', S.soundOn);
      if (S.soundOn) {
        try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); audioCtx.resume(); } catch { /* sin audio */ }
        toast('Sonido de alerta activado en este navegador');
      } else toast('Sonido de alerta desactivado');
      render();
    });
  }

  // ---------- Conexión con la base de datos ----------
  let started = false;
  function listen() {
    if (started) return;
    started = true;
    const denied = err => toast('Sin permiso para leer: ' + err.message, 'err');

    db.ref('.info/serverTimeOffset').on('value', s => { S.offset = s.val() || 0; });
    db.ref('.info/connected').on('value', s => { S.nube = !!s.val(); render(); });
    refs.estado.on('value', s => { S.estado = s.val() || {}; render(); }, denied);
    refs.control.on('value', s => { S.control = s.val() || {}; render(); }, denied);
    refs.hist.on('value', s => {
      const v = s.val() || {};
      S.hist = Object.keys(v).sort().map(k => v[k]);
      makeChart();
    }, denied);
    refs.eventos.on('value', s => {
      const v = s.val() || {};
      S.eventos = Object.keys(v).sort().reverse().map(k => v[k]);
      renderEventos();
    }, denied);
  }

  function init() {
    buildControls();
    bindUI();
    applyTheme(store.get('theme') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
    render();
    setInterval(render, 1000);   // refresca "hace X" y el estado de conexión

    if (!auth) return;
    auth.onAuthStateChanged(u => { if (u) listen(); });
    auth.signInAnonymously().catch(err => {
      setText('#chip-nube span', 'Error de acceso');
      toast('No se pudo iniciar sesión: ' + err.message, 'err');
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
