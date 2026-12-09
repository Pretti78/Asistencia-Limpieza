'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const form = $('form-fichar');
  const employeeSelect = $('employee');
  const dniInput = $('dni');
  const remember = $('remember');
  const buildingWrap = $('building-wrap');
  const buildingSelect = $('building');
  const result = $('result');
  const history = $('history');
  const STORAGE_KEY = 'asistencia.empleado';
  const OLD_NAME_KEY = 'asistencia.nombre'; // la versión anterior guardaba el nombre escrito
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

  // ---------- Personal y edificios ----------
  let employees = [];
  let buildings = [];

  async function getJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error();
    return res.json();
  }

  function fillEmployees() {
    const current = employeeSelect.value;
    const first = new Option(employees.length ? 'Elegí tu nombre…' : 'Todavía no hay personal cargado', '');
    employeeSelect.replaceChildren(first, ...employees.map((e) => new Option(e.name, e.id)));
    employeeSelect.value = employees.some((e) => String(e.id) === current) ? current : '';
  }

  // Arriba, los edificios asignados a la persona; debajo, el resto (para reemplazos).
  function fillBuildings() {
    const emp = employees.find((e) => String(e.id) === employeeSelect.value);
    const current = buildingSelect.value;
    const option = (b) => new Option(b.name, b.id);
    const group = (label, list) => {
      const g = document.createElement('optgroup');
      g.label = label;
      g.append(...list.map(option));
      return g;
    };
    buildingSelect.replaceChildren(new Option(emp ? 'Elegí el edificio…' : 'Primero elegí tu nombre', ''));
    if (emp) {
      const mine = buildings.filter((b) => emp.building_ids.includes(b.id));
      const others = buildings.filter((b) => !emp.building_ids.includes(b.id));
      if (mine.length) {
        buildingSelect.append(group('Tus edificios', mine));
        if (others.length) buildingSelect.append(group('Otros edificios (reemplazos)', others));
      } else {
        buildingSelect.append(...others.map(option));
      }
    }
    buildingSelect.disabled = !emp;
    buildingSelect.value = emp && buildings.some((b) => String(b.id) === current) ? current : '';
    buildingWrap.hidden = !buildings.length; // sin edificios cargados no se pide
  }

  // Las listas se vuelven a pedir cada tanto: en una tablet fija la página queda abierta días.
  async function loadLists() {
    try {
      [employees, buildings] = await Promise.all([getJson('/api/empleados'), getJson('/api/edificios')]);
      fillEmployees();
      fillBuildings();
    } catch (e) {
      if (!employees.length) employeeSelect.options[0].textContent = 'No se pudo cargar la lista. Recargá la página.';
    }
  }

  employeeSelect.addEventListener('change', fillBuildings);
  setInterval(loadLists, 10 * 60 * 1000);

  // ---------- Nombre recordado ----------
  loadLists().then(() => {
    let saved = localStorage.getItem(STORAGE_KEY);
    const oldName = localStorage.getItem(OLD_NAME_KEY);
    if (employees.length && oldName) {
      const match = employees.find((e) => e.name.toLowerCase() === oldName.trim().toLowerCase());
      if (!saved && match) localStorage.setItem(STORAGE_KEY, (saved = String(match.id)));
      localStorage.removeItem(OLD_NAME_KEY);
    }
    if (saved && employees.some((e) => String(e.id) === saved)) {
      employeeSelect.value = saved;
      remember.checked = true;
      fillBuildings();
      buildingSelect.focus();
    } else {
      employeeSelect.focus();
    }
  });
  remember.addEventListener('change', () => {
    if (!remember.checked) localStorage.removeItem(STORAGE_KEY);
  });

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

  /** Datos del formulario en el orden de la pantalla; el edificio solo se pide para la entrada. */
  function collect(type) {
    const body = { employee_id: Number(employeeSelect.value) };
    if (!body.employee_id) {
      show('err', 'Falta tu nombre', 'Elegí tu nombre de la lista.');
      employeeSelect.focus();
      return null;
    }
    if (type === 'entrada' && !buildingWrap.hidden) {
      if (!buildingSelect.value) {
        show('err', 'Falta el edificio', 'Elegí el edificio en el que vas a trabajar.');
        buildingSelect.focus();
        return null;
      }
      body.building_id = Number(buildingSelect.value);
    }
    body.dni = dniInput.value.replace(/[.\s-]/g, '');
    if (!/^\d{6,10}$/.test(body.dni)) {
      show('err', 'DNI inválido', 'Escribí tu DNI, solo los números.');
      dniInput.focus();
      return null;
    }
    return body;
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
    const body = collect(type);
    if (!body) return;

    setBusy(true, { button, text: 'Registrando…' });
    history.hidden = true;
    try {
      const location = await getLocation();
      const data = await post('/api/fichar', { ...body, type, location });
      if (remember.checked) localStorage.setItem(STORAGE_KEY, String(body.employee_id));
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
      if (!remember.checked) {
        employeeSelect.value = '';
        fillBuildings();
      }
    } catch (err) {
      show('err', 'No se pudo registrar', err.message);
      dniInput.select();
      loadLists(); // por si cambió algo en el panel (un edificio desactivado, por ejemplo)
    } finally {
      setBusy(false);
    }
  });

  $('btn-history').addEventListener('click', async () => {
    if (busy) return;
    const body = collect(null);
    if (!body) return;
    setBusy(true);
    try {
      const data = await post('/api/mis-registros', body);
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
