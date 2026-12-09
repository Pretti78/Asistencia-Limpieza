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

module.exports = { compareNames, byName, activeBuildings };
