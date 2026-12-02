'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const form = $('form-fichar');
  const docInput = $('document');
  const pinInput = $('pin');
  const remember = $('remember');
  const result = $('result');
  const history = $('history');
  const STORAGE_KEY = 'asistencia.documento';
  let clearTimer = null;
  let busy = false;

  // ---------- Reloj ----------
  let timeFmt, dateFmt;
  function setFormatters(timeZone) {
    timeFmt = new Intl.DateTimeFormat('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone });
    dateFmt = new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone });
  }
  setFormatters(undefined);
  function tick() {
    const now = new Date();
    $('clock-time').textContent = timeFmt.format(now);
    $('clock-date').textContent = dateFmt.format(now);
  }
  tick();
  setInterval(tick, 1000);

  fetch('/api/config')
    .then((r) => r.json())
    .then((cfg) => {
      $('app-name').textContent = cfg.appName;
      document.title = `Fichaje · ${cfg.appName}`;
      try {
        setFormatters(cfg.timezone);
        tick();
      } catch (e) {
        /* zona horaria no soportada por el navegador: se usa la local */
      }
    })
    .catch(() => {});

  // ---------- Documento recordado ----------
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    docInput.value = saved;
    remember.checked = true;
  }
  remember.addEventListener('change', () => {
    if (!remember.checked) localStorage.removeItem(STORAGE_KEY);
  });
  (saved ? pinInput : docInput).focus();

  // ---------- Ubicación (opcional, no bloquea el fichaje) ----------
  function getLocation() {
    return new Promise((resolve) => {
      if (!window.isSecureContext || !navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 6000, maximumAge: 60000 }
      );
    });
  }

  function show(type, title, text) {
    clearTimeout(clearTimer);
    result.className = `result ${type}`;
    result.replaceChildren();
    const strong = document.createElement('strong');
    strong.textContent = title;
    result.append(strong, document.createTextNode(text));
    result.hidden = false;
    clearTimer = setTimeout(() => (result.hidden = true), type === 'ok' ? 8000 : 12000);
  }

  function setBusy(on, label) {
    busy = on;
    for (const b of form.querySelectorAll('button')) {
      b.disabled = on;
      if (on && label && b === label.button) {
        b.dataset.html = b.innerHTML;
        b.textContent = label.text;
      } else if (!on && b.dataset.html) {
        b.innerHTML = b.dataset.html;
        delete b.dataset.html;
      }
    }
  }

  function credentials() {
    const doc = docInput.value.trim();
    const pin = pinInput.value.trim();
    if (!doc) {
      show('err', 'Falta el documento', 'Ingresá tu número de documento.');
      docInput.focus();
      return null;
    }
    if (!/^\d{4,6}$/.test(pin)) {
      show('err', 'PIN inválido', 'El PIN tiene entre 4 y 6 números.');
      pinInput.focus();
      return null;
    }
    return { document: doc, pin };
  }

  async function post(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'No se pudo completar la operación.');
    return data;
  }

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (busy) return;
    const button = ev.submitter;
    const type = button && button.value;
    if (type !== 'entrada' && type !== 'salida') return;
    const creds = credentials();
    if (!creds) return;

    setBusy(true, { button, text: 'Registrando…' });
    history.hidden = true;
    try {
      const location = await getLocation();
      const data = await post('/api/fichar', { ...creds, type, location });
      if (remember.checked) localStorage.setItem(STORAGE_KEY, creds.document);
      const r = data.record;
      if (type === 'entrada') {
        show('ok', `✔ Entrada registrada · ${r.entry_time}`, `¡Buen trabajo, ${data.employee}!`);
      } else {
        show('ok', `✔ Salida registrada · ${r.exit_time}`, `Trabajaste ${r.duration} h. ¡Hasta luego, ${data.employee}!`);
      }
      pinInput.value = '';
      if (!remember.checked) docInput.value = '';
    } catch (err) {
      show('err', 'No se pudo registrar', err.message);
      pinInput.select();
    } finally {
      setBusy(false);
    }
  });

  $('btn-history').addEventListener('click', async () => {
    if (busy) return;
    const creds = credentials();
    if (!creds) return;
    setBusy(true);
    try {
      const data = await post('/api/mis-registros', creds);
      $('history-title').textContent = `Últimos registros de ${data.employee}`;
      const list = $('history-list');
      list.replaceChildren();
      if (!data.records.length) {
        const li = document.createElement('li');
        li.textContent = 'Todavía no tenés registros.';
        list.append(li);
      }
      for (const r of data.records) {
        const li = document.createElement('li');
        const left = document.createElement('span');
        const right = document.createElement('span');
        left.textContent = `${r.date_display}  ${r.entry_time} → ${r.exit_time || '…'}`;
        right.textContent =
          r.status === 'completo' ? `${r.duration} h` : r.status === 'abierto' ? 'En curso' : 'Sin salida';
        li.append(left, right);
        list.append(li);
      }
      history.hidden = false;
      result.hidden = true;
      pinInput.value = '';
    } catch (err) {
      show('err', 'No se pudo consultar', err.message);
    } finally {
      setBusy(false);
    }
  });
})();
