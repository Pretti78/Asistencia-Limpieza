'use strict';
// Edificios donde trabaja el personal. Cada empleado elige uno al marcar la entrada.

const collator = new Intl.Collator('es', { numeric: true, sensitivity: 'base' });

/** Compara nombres de edificio respetando los números ("3 n° 737" va antes que "13 n° 244"). */
function compareNames(a, b) {
  return collator.compare(a, b);
}

function byName(a, b) {
  return compareNames(a.name, b.name);
}

/** Edificios que se pueden elegir en la pantalla de fichaje. */
function activeBuildings(db) {
  return db.prepare('SELECT id, name FROM buildings WHERE active = 1').all().sort(byName);
}

/**
 * Asignaciones empleado ↔ edificio, agrupadas.
 * byEmployee: id de empleado -> [{ id, name, active }] de sus edificios.
 * byBuilding: id de edificio -> [{ id, name }] de sus responsables.
 */
function assignments(db) {
  const rows = db
    .prepare(
      `SELECT eb.employee_id, e.name AS employee_name, eb.building_id, b.name AS building_name, b.active AS building_active
         FROM employee_buildings eb
         JOIN employees e ON e.id = eb.employee_id
         JOIN buildings b ON b.id = eb.building_id`
    )
    .all();
  const byEmployee = new Map();
  const byBuilding = new Map();
  for (const r of rows) {
    if (!byEmployee.has(r.employee_id)) byEmployee.set(r.employee_id, []);
    byEmployee.get(r.employee_id).push({ id: r.building_id, name: r.building_name, active: !!r.building_active });
    if (!byBuilding.has(r.building_id)) byBuilding.set(r.building_id, []);
    byBuilding.get(r.building_id).push({ id: r.employee_id, name: r.employee_name });
  }
  for (const list of byEmployee.values()) list.sort(byName);
  for (const list of byBuilding.values()) list.sort((a, b) => a.name.localeCompare(b.name, 'es'));
  return { byEmployee, byBuilding };
}

/** Reemplaza los edificios asignados a un empleado. */
function setAssignments(db, employeeId, buildingIds) {
  db.prepare('DELETE FROM employee_buildings WHERE employee_id = ?').run(employeeId);
  const insert = db.prepare('INSERT INTO employee_buildings (employee_id, building_id) VALUES (?, ?)');
  for (const id of buildingIds) insert.run(employeeId, id);
}

module.exports = { compareNames, byName, activeBuildings, assignments, setAssignments };
