'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const form = $('form-fichar');
  const nameInput = $('name');
  const dniInput = $('dni');
  const remember = $('remember');
  const buildingWrap = $('building-wrap');
  const buildingSelect = $('building');
  const result = $('result');
  const history = $('history');
  const STORAGE_KEY = 'asistencia.nombre';
  localStorage.removeItem('asistencia.documento'); // clave de una versión anterior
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

  // ---------- Edificios ----------
  // La lista se vuelve a pedir cada tanto: en una tablet fija la página queda abierta días.
  async function loadBuildings() {
    try {
      const res = await fetch('/api/edificios');
      if (!res.ok) throw new Error();
      const list = await res.json();
      const current = buildingSelect.value;
      buildingSelect.replaceChildren(new Option('Elegí el edificio…', ''), ...list.map((b) => new Option(b.name, b.id)));
      buildingSelect.value = list.some((b) => String(b.id) === current) ? current : '';
      buildingWrap.hidden = !list.length; // sin edificios cargados no se pide
    } catch (e) {
      if (buildingSelect.options.length <= 1) {
        buildingSelect.options[0].textContent = 'No se pudo cargar la lista. Recargá la página.';
        buildingWrap.hidden = false;
      }
    }
  }
  loadBuildings();
  setInterval(loadBuildings, 10 * 60 * 1000);

  // ---------- Nombre recordado ----------
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    nameInput.value = saved;
    remember.checked = true;
  }
  remember.addEventListener('change', () => {
    if (!remember.checked) localStorage.removeItem(STORAGE_KEY);
  });
  (saved ? dniInput : nameInput).focus();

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
    const name = nameInput.value.trim().replace(/\s+/g, ' ');
    const dni = dniInput.value.replace(/[.\s-]/g, '');
    if (name.split(' ').length < 2) {
      show('err', 'Falta tu nombre', 'Escribí tu nombre y apellido.');
      nameInput.focus();
      return null;
    }
    if (!/^\d{6,10}$/.test(dni)) {
      show('err', 'DNI inválido', 'Escribí tu DNI, solo los números.');
      dniInput.focus();
      return null;
    }
    return { name, dni };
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
    const body = { ...creds, type };
    if (type === 'entrada' && !buildingWrap.hidden) {
      if (!buildingSelect.value) {
        show('err', 'Falta el edificio', 'Elegí el edificio en el que vas a trabajar.');
        buildingSelect.focus();
        return;
      }
      body.building_id = Number(buildingSelect.value);
    }

    setBusy(true, { button, text: 'Registrando…' });
    history.hidden = true;
    try {
      const location = await getLocation();
      const data = await post('/api/fichar', { ...body, location });
      if (remember.checked) localStorage.setItem(STORAGE_KEY, creds.name);
      const r = data.record;
      if (type === 'entrada') {
        const where = r.building_name ? `En ${r.building_name}. ` : '';
        show('ok', `✔ Entrada registrada · ${r.entry_time}`, `${where}¡Buen trabajo, ${data.employee}!`);
      } else {
        const where = r.building_name ? ` en ${r.building_name}` : '';
        show('ok', `✔ Salida registrada · ${r.exit_time}`, `Trabajaste ${r.duration} h${where}. ¡Hasta luego, ${data.employee}!`);
      }
      dniInput.value = '';
      buildingSelect.value = '';
      if (!remember.checked) nameInput.value = '';
    } catch (err) {
      show('err', 'No se pudo registrar', err.message);
      dniInput.select();
      loadBuildings(); // por si el edificio elegido se desactivó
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
        if (r.building_name) {
          const where = document.createElement('small');
          where.className = 'where';
          where.textContent = r.building_name;
          left.append(where);
        }
        right.textContent =
          r.status === 'completo' ? `${r.duration} h` : r.status === 'abierto' ? 'En curso' : 'Sin salida';
        li.append(left, right);
        list.append(li);
      }
      history.hidden = false;
      result.hidden = true;
      dniInput.value = '';
    } catch (err) {
      show('err', 'No se pudo consultar', err.message);
    } finally {
      setBusy(false);
    }
  });
})();
