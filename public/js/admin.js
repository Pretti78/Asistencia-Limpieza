'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const state = { tz: undefined, employees: [], buildings: null, filters: null, report: null, tab: 'hoy', todayTimer: null };

  // ---------- Utilidades ----------

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  class ApiError extends Error {
    constructor(status, message) {
      super(message);
      this.status = status;
    }
  }

  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
    if (res.status === 401 && !url.endsWith('/login')) {
      showLogin(url.endsWith('/me') ? '' : 'Tu sesión venció. Ingresá de nuevo.');
      throw new ApiError(401, 'Sesión vencida');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error || 'No se pudo completar la operación.');
    return data;
  }

  function msgHtml(type, text) {
    return `<div class="msg msg-${type}">${esc(text)}</div>`;
  }

  let flashTimer;
  function flash(type, text) {
    $('flash').innerHTML = msgHtml(type, text);
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => ($('flash').innerHTML = ''), 6000);
  }

  function handleError(err, target) {
    if (err.status === 401) return;
    if (target) target.innerHTML = msgHtml('err', err.message);
    else flash('err', err.message);
  }

  /** Fecha 'YYYY-MM-DD' en la zona horaria de la app. */
  function todayStr(offsetDays = 0) {
    const d = new Date(Date.now() + offsetDays * 86400000);
    return new Intl.DateTimeFormat('en-CA', { timeZone: state.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  }

  function shiftDate(dateStr, days) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
  }

  function displayDate(dateStr) {
    const [y, m, d] = dateStr.split('-');
    return `${d}/${m}/${y}`;
  }

  const NONE = '<span class="muted">—</span>';

  /** <option> para empleados o edificios; los inactivos se marcan. */
  function options(list, firstLabel) {
    const first = firstLabel == null ? '' : `<option value="">${esc(firstLabel)}</option>`;
    return first + list.map((x) => `<option value="${x.id}">${esc(x.name)}${x.active ? '' : ' (inactivo)'}</option>`).join('');
  }

  /** Recarga un filtro "Todos / ..." conservando lo elegido si sigue existiendo. */
  function fillFilter(select, list) {
    const current = select.value;
    select.innerHTML = options(list, 'Todos');
    select.value = list.some((x) => String(x.id) === current) ? current : '';
  }

  const STATUS = {
    completo: '<span class="badge badge-green">Completo</span>',
    abierto: '<span class="badge badge-blue">En curso</span>',
    sin_salida: '<span class="badge badge-red">Sin salida</span>',
  };

  const TODAY_STATUS = {
    adentro: '<span class="badge badge-green">Trabajando</span>',
    salio: '<span class="badge badge-gray">Se retiró</span>',
    sin_registro: '<span class="badge badge-orange">Sin registro</span>',
  };

  function exitCell(r) {
    if (!r.exit_time) return '<span class="muted">—</span>';
    return r.exit_date_display ? `${esc(r.exit_time)} <span class="muted small">(${esc(r.exit_date_display)})</span>` : esc(r.exit_time);
  }

  function locationCell(r) {
    const links = [];
    for (const [loc, label] of [[r.entry_location, 'Entrada'], [r.exit_location, 'Salida']]) {
      if (loc) {
        const title = loc.accuracy != null ? `Precisión aprox. ${loc.accuracy} m` : '';
        links.push(`<a href="${esc(loc.url)}" target="_blank" rel="noopener" title="${esc(title)}">📍${label}</a>`);
      }
    }
    return links.join(' ') || '<span class="muted">—</span>';
  }

  // ---------- Diálogos ----------

  for (const btn of document.querySelectorAll('dialog [data-close]')) {
    btn.addEventListener('click', () => btn.closest('dialog').close());
  }

  function confirmDialog(text, okLabel = 'Confirmar') {
    const dlg = $('dlg-confirm');
    $('confirm-text').textContent = text;
    $('confirm-ok').textContent = okLabel;
    return new Promise((resolve) => {
      const done = (value) => {
        $('confirm-ok').onclick = $('confirm-cancel').onclick = null;
        dlg.onclose = null;
        dlg.close();
        resolve(value);
      };
      $('confirm-ok').onclick = () => done(true);
      $('confirm-cancel').onclick = () => done(false);
      dlg.onclose = () => resolve(false);
      dlg.showModal();
    });
  }

  // ---------- Sesión ----------

  function showLogin(message) {
    clearInterval(state.todayTimer);
    $('view-app').hidden = true;
    $('view-login').hidden = false;
    $('login-msg').innerHTML = message ? msgHtml('warn', message) : '';
    $('form-login').username.focus();
  }

  function showApp(me) {
    state.tz = me.timezone;
    $('app-title').textContent = me.appName;
    document.title = `Administración · ${me.appName}`;
    $('user-name').textContent = me.username;
    $('storage-warning').hidden = !me.storage_warning;
    $('view-login').hidden = true;
    $('view-app').hidden = false;
    selectTab(location.hash.slice(1) || 'hoy');
  }

  $('form-login').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    try {
      await api('POST', '/api/admin/login', { username: f.username.value, password: f.password.value });
      f.password.value = '';
      showApp(await api('GET', '/api/admin/me'));
    } catch (err) {
      $('login-msg').innerHTML = msgHtml('err', err.message);
    }
  });

  $('btn-logout').addEventListener('click', async () => {
    await api('POST', '/api/admin/logout').catch(() => {});
    showLogin();
  });

  // ---------- Pestañas ----------

  const TABS = ['hoy', 'reportes', 'empleados', 'edificios', 'cuenta'];

  function selectTab(name) {
    if (!TABS.includes(name)) name = 'hoy';
    state.tab = name;
    for (const btn of document.querySelectorAll('.tab')) btn.setAttribute('aria-selected', String(btn.dataset.tab === name));
    for (const t of TABS) $(`tab-${t}`).hidden = t !== name;
    history.replaceState(null, '', `#${name}`);
    clearInterval(state.todayTimer);
    if (name === 'hoy') {
      loadToday();
      state.todayTimer = setInterval(loadToday, 60000);
    } else if (name === 'reportes') {
      initReports();
    } else if (name === 'empleados') {
      loadEmployees();
    } else if (name === 'edificios') {
      loadBuildings();
    }
  }

  for (const btn of document.querySelectorAll('.tab')) {
    btn.addEventListener('click', () => selectTab(btn.dataset.tab));
  }

  // ---------- HOY ----------

  async function loadToday() {
    try {
      const data = await api('GET', '/api/admin/today');
      $('today-date').textContent = data.date_display;
      const missing = data.missing_dni;
      $('missing-dni').hidden = !missing.length;
      $('missing-dni').innerHTML = missing.length
        ? `<strong>Falta cargar el DNI de ${missing.length === 1 ? 'una persona' : `${missing.length} personas`}:</strong> ${missing.map(esc).join(', ')}.
           Hasta que lo cargues no aparecen en la pantalla de fichaje. <a href="#empleados" data-goto="empleados">Ir a Empleados</a>`
        : '';
      $('count-adentro').textContent = data.counts.adentro;
      $('count-salio').textContent = data.counts.salio;
      $('count-sin').textContent = data.counts.sin_registro;

      $('today-body').innerHTML = data.employees.length
        ? data.employees
            .map((e) => {
              // Si hoy pasó por más de un edificio, se aclara en cada registro.
              const several = new Set(e.records.map((r) => r.building_id)).size > 1;
              const recs = e.records
                .map((r) => {
                  const where = several && r.building_name ? ` (${esc(r.building_name)})` : '';
                  return `${esc(r.entry_time)}–${r.exit_time ? esc(r.exit_time) : '…'}${where}`;
                })
                .join(', ');
              return `<tr>
                <td>${esc(e.name)}</td>
                <td>${TODAY_STATUS[e.status]}</td>
                <td>${e.building ? esc(e.building) : NONE}</td>
                <td>${esc(e.first_entry || '—')}</td>
                <td>${esc(e.last_exit || '—')}</td>
                <td class="num">${e.minutes ? esc(e.duration) : '—'}</td>
                <td class="small muted">${recs || '—'}</td>
              </tr>`;
            })
            .join('')
        : '<tr><td colspan="7" class="empty">Todavía no cargaste empleados. Andá a la pestaña “Empleados”.</td></tr>';

      $('buildings-today-box').hidden = !data.buildings.length;
      $('buildings-today-body').innerHTML = data.buildings
        .map((b) => {
          const working = b.working.map((w) => `${esc(w.name)} <span class="muted small">desde ${esc(w.since)}</span>`).join('<br>');
          const left = b.left.map(esc).join(', ');
          return `<tr${working || left ? '' : ' class="idle"'}>
            <td>${esc(b.name)}</td>
            <td class="small">${b.assigned.length ? b.assigned.map(esc).join(', ') : NONE}</td>
            <td>${working || NONE}</td>
            <td>${left || NONE}</td>
            <td class="num">${b.minutes ? esc(b.duration) : '—'}</td>
          </tr>`;
        })
        .join('');

      $('incomplete-box').hidden = !data.incomplete.length;
      $('incomplete-body').innerHTML = data.incomplete
        .map(
          (r) => `<tr>
            <td>${esc(r.date_display)}</td>
            <td>${esc(r.employee_name)}</td>
            <td>${r.building_name ? esc(r.building_name) : NONE}</td>
            <td>${esc(r.entry_time)}</td>
            <td><div class="row-actions"><button class="btn btn-small" type="button" data-fix="${r.id}">Cargar salida</button></div></td>
          </tr>`
        )
        .join('');
      for (const btn of $('incomplete-body').querySelectorAll('[data-fix]')) {
        const r = data.incomplete.find((x) => x.id === Number(btn.dataset.fix));
        btn.addEventListener('click', () => openRecordDialog(r));
      }
    } catch (err) {
      handleError(err);
    }
  }

  $('btn-refresh-today').addEventListener('click', loadToday);
  $('missing-dni').addEventListener('click', (ev) => {
    const link = ev.target.closest('[data-goto]');
    if (!link) return;
    ev.preventDefault();
    selectTab(link.dataset.goto);
  });

  // ---------- EMPLEADOS ----------

  async function fetchEmployees() {
    state.employees = await api('GET', '/api/admin/employees');
    fillFilter($('report-employee'), state.employees);
    return state.employees;
  }

  /** Casillas para asignar edificios: los activos, y los inactivos que ya estén elegidos. */
  function renderChecks(container, selectedIds = []) {
    const list = (state.buildings || []).filter((b) => b.active || selectedIds.includes(b.id));
    container.innerHTML = list.length
      ? list
          .map(
            (b) => `<label class="check"><input type="checkbox" value="${b.id}"${selectedIds.includes(b.id) ? ' checked' : ''}>
              ${esc(b.name)}${b.active ? '' : ' (inactivo)'}</label>`
          )
          .join('')
      : '<span class="muted small">No hay edificios cargados.</span>';
  }

  function checkedIds(container) {
    return [...container.querySelectorAll('input:checked')].map((i) => Number(i.value));
  }

  async function loadEmployees() {
    try {
      const [list] = await Promise.all([fetchEmployees(), fetchBuildings()]);
      const addChecks = $('form-employee').querySelector('[data-checks]');
      renderChecks(addChecks, checkedIds(addChecks));
      $('employees-body').innerHTML = list.length
        ? list
            .map(
              (e) => `<tr>
                <td>${esc(e.name)}</td>
                <td>${e.document ? esc(e.document) : '<span class="badge badge-orange" title="Sin DNI no puede fichar">Falta DNI</span>'}</td>
                <td class="small">${e.buildings.length ? e.buildings.map((b) => esc(b.name)).join(', ') : '<span class="muted">Sin asignar</span>'}</td>
                <td>${e.active ? '<span class="badge badge-green">Activo</span>' : '<span class="badge badge-gray">Inactivo</span>'}</td>
                <td class="num">${e.record_count}</td>
                <td><div class="row-actions">
                  <button class="btn btn-secondary btn-small" type="button" data-edit="${e.id}">Editar</button>
                  <button class="btn btn-secondary btn-small" type="button" data-toggle="${e.id}">${e.active ? 'Desactivar' : 'Activar'}</button>
                  ${e.record_count === 0 ? `<button class="btn btn-danger btn-small" type="button" data-delete="${e.id}">Eliminar</button>` : ''}
                </div></td>
              </tr>`
            )
            .join('')
        : '<tr><td colspan="6" class="empty">No hay empleados cargados.</td></tr>';
    } catch (err) {
      handleError(err);
    }
  }

  $('employees-body').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button');
    if (!btn) return;
    const id = Number(btn.dataset.edit || btn.dataset.toggle || btn.dataset.delete);
    const emp = state.employees.find((e) => e.id === id);
    if (!emp) return;
    try {
      if (btn.dataset.edit) {
        openEmployeeDialog(emp);
      } else if (btn.dataset.toggle) {
        if (emp.active && !(await confirmDialog(`¿Desactivar a ${emp.name}? No va a poder fichar hasta que lo vuelvas a activar. Su historial se conserva.`, 'Desactivar'))) return;
        await api('PATCH', `/api/admin/employees/${id}`, { active: !emp.active });
        flash('ok', `${emp.name} ${emp.active ? 'desactivado' : 'activado'}.`);
        loadEmployees();
      } else if (btn.dataset.delete) {
        if (!(await confirmDialog(`¿Eliminar a ${emp.name}? Esta acción no se puede deshacer.`, 'Eliminar'))) return;
        await api('DELETE', `/api/admin/employees/${id}`);
        flash('ok', `${emp.name} eliminado.`);
        loadEmployees();
      }
    } catch (err) {
      handleError(err);
    }
  });

  $('form-employee').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    try {
      const checks = f.querySelector('[data-checks]');
      const emp = await api('POST', '/api/admin/employees', {
        name: f.elements.name.value,
        document: f.document.value,
        building_ids: checkedIds(checks),
      });
      f.reset();
      renderChecks(checks);
      flash('ok', emp.document ? `${emp.name} agregado. Ya puede fichar eligiendo su nombre y con su DNI.` : `${emp.name} agregado. Cargale el DNI para que pueda fichar.`);
      loadEmployees();
      f.elements.name.focus();
    } catch (err) {
      handleError(err);
    }
  });

  let editingEmployee = null;
  function openEmployeeDialog(emp) {
    editingEmployee = emp;
    const f = $('form-edit-employee');
    f.elements.name.value = emp.name;
    f.document.value = emp.document || '';
    f.active.checked = emp.active;
    renderChecks(f.querySelector('[data-checks]'), emp.buildings.map((b) => b.id));
    $('employee-msg').innerHTML = '';
    $('dlg-employee').showModal();
  }

  $('form-edit-employee').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const body = {
      name: f.elements.name.value,
      document: f.document.value,
      active: f.active.checked,
      building_ids: checkedIds(f.querySelector('[data-checks]')),
    };
    try {
      await api('PATCH', `/api/admin/employees/${editingEmployee.id}`, body);
      $('dlg-employee').close();
      flash('ok', 'Empleado actualizado.');
      loadEmployees();
    } catch (err) {
      handleError(err, $('employee-msg'));
    }
  });

  // ---------- EDIFICIOS ----------

  async function fetchBuildings() {
    state.buildings = await api('GET', '/api/admin/buildings');
    fillFilter($('report-building'), state.buildings);
    return state.buildings;
  }

  async function loadBuildings() {
    try {
      const list = await fetchBuildings();
      $('buildings-body').innerHTML = list.length
        ? list
            .map(
              (b) => `<tr>
                <td>${esc(b.name)}</td>
                <td class="small">${b.employees.length ? b.employees.map((e) => esc(e.name)).join(', ') : NONE}</td>
                <td>${b.active ? '<span class="badge badge-green">Activo</span>' : '<span class="badge badge-gray">Inactivo</span>'}</td>
                <td class="num">${b.record_count}</td>
                <td><div class="row-actions">
                  <button class="btn btn-secondary btn-small" type="button" data-edit="${b.id}">Editar</button>
                  <button class="btn btn-secondary btn-small" type="button" data-toggle="${b.id}">${b.active ? 'Desactivar' : 'Activar'}</button>
                  ${b.record_count === 0 ? `<button class="btn btn-danger btn-small" type="button" data-delete="${b.id}">Eliminar</button>` : ''}
                </div></td>
              </tr>`
            )
            .join('')
        : '<tr><td colspan="5" class="empty">No hay edificios cargados. Mientras no haya ninguno activo, la pantalla de fichaje no pide edificio.</td></tr>';
    } catch (err) {
      handleError(err);
    }
  }

  $('buildings-body').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button');
    if (!btn) return;
    const id = Number(btn.dataset.edit || btn.dataset.toggle || btn.dataset.delete);
    const building = state.buildings?.find((b) => b.id === id);
    if (!building) return;
    try {
      if (btn.dataset.edit) {
        openBuildingDialog(building);
      } else if (btn.dataset.toggle) {
        if (building.active && !(await confirmDialog(`¿Desactivar el edificio ${building.name}? Deja de aparecer en la pantalla de fichaje. Su historial se conserva.`, 'Desactivar'))) return;
        await api('PATCH', `/api/admin/buildings/${id}`, { active: !building.active });
        flash('ok', `${building.name} ${building.active ? 'desactivado' : 'activado'}.`);
        loadBuildings();
      } else if (btn.dataset.delete) {
        if (!(await confirmDialog(`¿Eliminar el edificio ${building.name}? Esta acción no se puede deshacer.`, 'Eliminar'))) return;
        await api('DELETE', `/api/admin/buildings/${id}`);
        flash('ok', `${building.name} eliminado.`);
        loadBuildings();
      }
    } catch (err) {
      handleError(err);
    }
  });

  $('form-building').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    try {
      const building = await api('POST', '/api/admin/buildings', { name: f.elements.name.value });
      f.reset();
      flash('ok', `${building.name} agregado. Ya aparece en la pantalla de fichaje.`);
      loadBuildings();
      f.elements.name.focus();
    } catch (err) {
      handleError(err);
    }
  });

  let editingBuilding = null;
  function openBuildingDialog(building) {
    editingBuilding = building;
    const f = $('form-edit-building');
    f.elements.name.value = building.name;
    f.active.checked = building.active;
    $('building-msg').innerHTML = '';
    $('dlg-building').showModal();
  }

  $('form-edit-building').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    try {
      await api('PATCH', `/api/admin/buildings/${editingBuilding.id}`, { name: f.elements.name.value, active: f.active.checked });
      $('dlg-building').close();
      flash('ok', 'Edificio actualizado.');
      loadBuildings();
    } catch (err) {
      handleError(err, $('building-msg'));
    }
  });

  // ---------- REPORTES ----------

  function rangeFor(name) {
    const today = todayStr();
    const [y, m] = today.split('-').map(Number);
    const weekday = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7; // 0 = lunes
    switch (name) {
      case 'today':
        return [today, today];
      case 'yesterday':
        return [shiftDate(today, -1), shiftDate(today, -1)];
      case 'week':
        return [shiftDate(today, -weekday), today];
      case 'lastweek':
        return [shiftDate(today, -weekday - 7), shiftDate(today, -weekday - 1)];
      case 'lastmonth': {
        const first = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
        const last = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
        return [first, last];
      }
      case 'month':
      default:
        return [`${today.slice(0, 7)}-01`, today];
    }
  }

  async function initReports() {
    const f = $('form-report');
    if (!f.from.value) [f.from.value, f.to.value] = rangeFor('month');
    try {
      await Promise.all([fetchEmployees(), fetchBuildings()]);
    } catch (err) {
      return handleError(err);
    }
    loadReport();
  }

  for (const btn of document.querySelectorAll('[data-range]')) {
    btn.addEventListener('click', () => {
      const f = $('form-report');
      [f.from.value, f.to.value] = rangeFor(btn.dataset.range);
      loadReport();
    });
  }

  $('form-report').addEventListener('submit', (ev) => {
    ev.preventDefault();
    loadReport();
  });

  function currentFilters() {
    const f = $('form-report');
    return { from: f.from.value, to: f.to.value, employee_id: f.employee_id.value, building_id: f.building_id.value };
  }

  function queryString(filters, extra = {}) {
    const params = new URLSearchParams({ from: filters.from, to: filters.to, ...extra });
    if (filters.employee_id) params.set('employee_id', filters.employee_id);
    if (filters.building_id) params.set('building_id', filters.building_id);
    return params.toString();
  }

  async function loadReport() {
    const filters = currentFilters();
    try {
      const report = await api('GET', `/api/admin/report?${queryString(filters)}`);
      state.filters = filters;
      state.report = report;
      renderReport(report);
    } catch (err) {
      handleError(err);
    }
  }

  function renderReport(r) {
    $('report-out').hidden = false;
    const emp = state.filters.employee_id && state.employees.find((e) => String(e.id) === state.filters.employee_id);
    const building = state.filters.building_id && state.buildings?.find((b) => String(b.id) === state.filters.building_id);
    const range = r.from === r.to ? displayDate(r.from) : `${displayDate(r.from)} al ${displayDate(r.to)}`;
    $('report-title').textContent = `Reporte ${range}${emp ? ` · ${emp.name}` : ''}${building ? ` · ${building.name}` : ''}`;
    $('tot-hours').textContent = r.totals.hours;
    $('tot-records').textContent = r.totals.records;
    $('tot-employees').textContent = r.totals.employees;
    $('tot-incomplete').textContent = r.totals.incomplete;

    $('summary-body').innerHTML = r.summary.length
      ? r.summary
          .map(
            (s) => `<tr>
              <td>${esc(s.employee_name)}</td>
              <td>${esc(s.employee_document)}</td>
              <td class="num">${s.days}</td>
              <td class="num">${s.records}</td>
              <td class="num"><strong>${esc(s.hours)}</strong></td>
              <td class="num">${esc(s.avg_per_day)}</td>
              <td class="num">${s.incomplete ? `<span class="badge badge-red">${s.incomplete}</span>` : '0'}</td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="7" class="empty">No hay registros en este período.</td></tr>';
    $('summary-foot').innerHTML = r.summary.length
      ? `<tr><td colspan="3">Total</td><td class="num">${r.totals.records}</td><td class="num">${esc(r.totals.hours)}</td><td></td><td class="num">${r.totals.incomplete}</td></tr>`
      : '';

    $('building-summary-body').innerHTML = r.by_building.length
      ? r.by_building
          .map(
            (s) => `<tr>
              <td>${s.building_id ? esc(s.building_name) : `<span class="muted">${esc(s.building_name)}</span>`}</td>
              <td class="num">${s.employees}</td>
              <td class="num">${s.days}</td>
              <td class="num">${s.records}</td>
              <td class="num"><strong>${esc(s.hours)}</strong></td>
              <td class="num">${s.incomplete ? `<span class="badge badge-red">${s.incomplete}</span>` : '0'}</td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="6" class="empty">No hay registros en este período.</td></tr>';
    $('building-summary-foot').innerHTML = r.by_building.length
      ? `<tr><td>Total</td><td class="num">${r.totals.employees}</td><td></td><td class="num">${r.totals.records}</td><td class="num">${esc(r.totals.hours)}</td><td class="num">${r.totals.incomplete}</td></tr>`
      : '';

    $('detail-body').innerHTML = r.records.length
      ? r.records
          .map(
            (x) => `<tr>
              <td>${esc(x.date_display)}</td>
              <td>${esc(x.employee_name)}</td>
              <td>${x.building_name ? esc(x.building_name) : NONE}</td>
              <td>${esc(x.entry_time)}</td>
              <td>${exitCell(x)}</td>
              <td class="num">${x.duration ? esc(x.duration) : '—'}</td>
              <td>${STATUS[x.status]} ${x.manual ? '<span class="badge badge-gray" title="Creado o modificado por un administrador">Corregido</span>' : ''}</td>
              <td class="small">${locationCell(x)}</td>
              <td class="small">${esc(x.note)}</td>
              <td><div class="row-actions">
                <button class="btn btn-secondary btn-small" type="button" data-edit="${x.id}">Editar</button>
                <button class="btn btn-danger btn-small" type="button" data-delete="${x.id}" aria-label="Eliminar">✕</button>
              </div></td>
            </tr>`
          )
          .join('')
      : '<tr><td colspan="10" class="empty">No hay registros en este período.</td></tr>';
  }

  $('detail-body').addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button');
    if (!btn || !state.report) return;
    const r = state.report.records.find((x) => x.id === Number(btn.dataset.edit || btn.dataset.delete));
    if (!r) return;
    if (btn.dataset.edit) return openRecordDialog(r);
    const ok = await confirmDialog(
      `¿Eliminar el registro de ${r.employee_name} del ${r.date_display} (${r.entry_time} → ${r.exit_time || 'sin salida'})?`,
      'Eliminar'
    );
    if (!ok) return;
    try {
      await api('DELETE', `/api/admin/records/${r.id}`);
      flash('ok', 'Registro eliminado.');
      loadReport();
    } catch (err) {
      handleError(err);
    }
  });

  for (const btn of document.querySelectorAll('[data-csv]')) {
    btn.addEventListener('click', async () => {
      if (!state.filters) return;
      try {
        const res = await fetch(`/api/admin/report.csv?${queryString(state.filters, { type: btn.dataset.csv })}`, { credentials: 'same-origin' });
        if (res.status === 401) return showLogin('Tu sesión venció. Ingresá de nuevo.');
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'No se pudo exportar.');
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `asistencia-${btn.dataset.csv}-${state.filters.from}_a_${state.filters.to}.csv`;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      } catch (err) {
        flash('err', err.message);
      }
    });
  }

  $('btn-print').addEventListener('click', () => window.print());

  // ---------- Diálogo de registro (alta / edición manual) ----------

  let editingRecord = null;

  async function openRecordDialog(record) {
    editingRecord = record || null;
    const f = $('form-record');
    try {
      if (!state.buildings) await fetchBuildings();
      if (!record && !state.employees.length) await fetchEmployees();
    } catch (err) {
      return handleError(err);
    }
    f.reset();
    $('record-msg').innerHTML = '';
    $('record-building').innerHTML = options(state.buildings, '— Sin edificio —');
    if (record) {
      $('dlg-record-title').textContent = 'Corregir registro';
      $('record-employee-wrap').hidden = true;
      $('record-employee-name').hidden = false;
      $('record-employee-name').textContent = record.employee_name;
      f.entry.value = record.entry_input;
      f.exit.value = record.exit_input || '';
      f.note.value = record.note || '';
      f.building_id.value = record.building_id ?? '';
    } else {
      $('dlg-record-title').textContent = 'Agregar registro manual';
      $('record-employee-wrap').hidden = false;
      $('record-employee-name').hidden = true;
      $('record-employee').innerHTML = options(state.employees);
      if (state.filters?.employee_id) $('record-employee').value = state.filters.employee_id;
      if (state.filters?.building_id) f.building_id.value = state.filters.building_id;
    }
    $('dlg-record').showModal();
    (record ? f.exit : f.employee_id).focus();
  }

  $('btn-add-record').addEventListener('click', () => openRecordDialog(null));

  $('form-record').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const body = {
      entry: f.entry.value,
      exit: f.exit.value || null,
      note: f.note.value,
      building_id: f.building_id.value ? Number(f.building_id.value) : null,
    };
    try {
      if (editingRecord) {
        await api('PATCH', `/api/admin/records/${editingRecord.id}`, body);
      } else {
        await api('POST', '/api/admin/records', { ...body, employee_id: Number(f.employee_id.value) });
      }
      $('dlg-record').close();
      flash('ok', editingRecord ? 'Registro corregido.' : 'Registro agregado.');
      if (state.tab === 'hoy') loadToday();
      if (state.tab === 'reportes') loadReport();
    } catch (err) {
      handleError(err, $('record-msg'));
    }
  });

  // ---------- CUENTA ----------

  $('form-password').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    if (f.next.value !== f.repeat.value) return flash('err', 'Las contraseñas nuevas no coinciden.');
    try {
      await api('POST', '/api/admin/password', { current: f.current.value, next: f.next.value });
      f.reset();
      flash('ok', 'Contraseña actualizada. Se cerraron las demás sesiones abiertas.');
    } catch (err) {
      handleError(err);
    }
  });

  // ---------- Inicio ----------

  api('GET', '/api/admin/me')
    .then(showApp)
    .catch((err) => {
      if (err.status !== 401) showLogin(err.message);
    });
})();
