# Asistencia Limpieza

App web para registrar la **entrada y salida** del personal de limpieza y sacar **reportes de horas trabajadas**.

- Los empleados fichan desde el celular o desde una tablet fija en el lugar: **eligen su nombre** de la lista, el **edificio** y confirman con su **DNI**.
- El encargado/a entra a un **panel de administración** para ver quién está trabajando, corregir registros y exportar reportes a Excel.

No maneja turnos: cada persona ya tiene su fecha y horario asignados. La app solo registra cuándo entró y cuándo salió realmente.

---

## Funciones

### Pantalla de fichaje (`/`)
- Reloj grande con fecha y hora.
- Botones **ENTRADA** y **SALIDA**, pensados para usar con el dedo.
- Cada persona **elige su nombre** de una lista (solo aparecen las activas con DNI cargado) y confirma con su **DNI**.
- Al marcar la **entrada** elige el **edificio**: arriba le aparecen **sus edificios asignados** y debajo el resto, por si cubre a otra persona. La salida cierra esa entrada, así que no hace falta volver a elegirlo. Si no hay edificios activos, no se pide.
- Opción "Recordar mi nombre en este dispositivo" para no elegirlo cada vez (el DNI nunca se guarda).
- Si el navegador lo permite, guarda la **ubicación GPS** del fichaje (opcional: si no hay permiso, igual se registra).
- "Ver mis últimos registros": cada empleado puede consultar sus últimos 10 fichajes.
- Validaciones para evitar errores:
  - No permite dos entradas seguidas ni una salida sin entrada.
  - No permite marcar la salida en el mismo minuto de la entrada (toque accidental).
  - Si alguien se olvidó de marcar la salida, después de 16 h (configurable) esa entrada queda como **"Sin salida"** y no le impide fichar al día siguiente.
  - Bloqueo temporal tras 5 intentos fallidos con el mismo DNI.

### Panel de administración (`/admin`)
- **Hoy**: quién está trabajando (y en qué edificio), quién ya se fue y quién no fichó, con las horas acumuladas en el día. Un cuadro **por edificio** muestra su responsable, quién está ahora en cada uno y quién ya se retiró. Avisa si a alguien le falta cargar el DNI. Además lista los **registros sin salida** de los últimos 31 días para corregirlos con un clic.
- **Reportes**: por rango de fechas (atajos: hoy, ayer, esta semana, semana pasada, este mes, mes pasado), por empleado y por edificio.
  - Resumen por empleado: días trabajados, registros, horas totales, promedio por día y registros sin salida.
  - Resumen por edificio: empleados, días, registros, horas y registros sin salida.
  - Detalle de cada registro, con edificio, ubicación (enlace a Google Maps) y nota.
  - **Exportar a Excel** (CSV con `;` y acentos correctos) e **imprimir**.
  - **Agregar, corregir o eliminar** registros a mano. Los registros tocados por un administrador quedan marcados como "Corregido" y pueden llevar una nota con el motivo.
- **Empleados**: alta (nombre y apellido, DNI y **edificios asignados**), edición, activar/desactivar. El DNI se puede cargar después, pero sin DNI la persona no puede fichar. Un empleado con historial no se puede borrar, solo desactivar, para no perder los registros. Viene cargado el personal actual con sus edificios (falta cargarles el DNI).
- **Edificios**: alta, edición, activar/desactivar, y quién es el responsable de cada uno. Vienen cargados los edificios actuales. Uno desactivado deja de aparecer en la pantalla de fichaje; si tiene historial, no se puede borrar.
- **Cuenta**: cambio de contraseña del administrador.

---

## Cómo usarla en tu computadora

Requisito: [Node.js](https://nodejs.org) 22.9 o más nuevo.

```bash
npm install
```

```bash
npm start
```

Abrí:
- Fichaje: http://localhost:3000
- Administración: http://localhost:3000/admin

El usuario del panel es **admin**, con la **contraseña inicial de la instalación** (en el código solo está su hash, en `src/auth.js`). Cambiala desde la pestaña "Cuenta".

### Primeros pasos
1. Entrá a `/admin` → "Empleados": cargale el DNI a cada persona y revisá sus edificios asignados. Para sumar a alguien, cargá su nombre, DNI y edificios.
2. Avisale a cada uno que ficha eligiendo su nombre y escribiendo su DNI.
3. Abrí la pantalla de fichaje en la tablet del lugar o compartí el enlace para que la usen desde el celular.

---

## Configuración

Copiá `.env.example` como `.env` y ajustá lo que necesites:

| Variable | Para qué sirve | Valor por defecto |
|---|---|---|
| `PORT` | Puerto HTTP | `3000` |
| `APP_NAME` | Nombre que se muestra en pantalla | `Asistencia Limpieza` |
| `APP_TIMEZONE` | Zona horaria de los horarios y reportes | `America/Argentina/Buenos_Aires` |
| `DB_FILE` | Archivo de la base de datos | `./data/asistencia.db` (en Railway, dentro del volumen si hay uno) |
| `MAX_SHIFT_HOURS` | Horas tras las cuales una entrada sin salida se da por olvidada | `16` |
| `TRUST_PROXY` | Poner `1` si corre detrás de un hosting con HTTPS | `0` (en Railway se activa solo) |

### ¿Te olvidaste la contraseña del admin?

```bash
npm run reset-admin -- admin NuevaClave123
```

---

## Publicarla en internet

Para que los empleados fichen desde el celular, la app tiene que estar en un servidor con **HTTPS**. El GPS del navegador solo funciona con HTTPS.

Toda la información se guarda en **un solo archivo** (`DB_FILE`), así que el hosting tiene que ofrecer **disco persistente**. Si no, los datos se pierden en cada reinicio.

### Railway (recomendado)

1. Crear un servicio desde este repo de GitHub (rama `main`). Railway usa el `Dockerfile` y despliega solo en cada push.
2. **Agregar un volumen** al servicio (clic derecho sobre el servicio → *Attach volume*, o `Ctrl/Cmd + K` → "Volume"), montado en `/data`. La app lo detecta sola y guarda ahí la base. **Sin volumen, los datos se borran en cada deploy** (los logs lo avisan).
3. En *Settings → Networking* tocar **Generate Domain** para obtener la dirección pública con HTTPS. El dominio tiene que apuntar al **puerto 8001**, que es el que fija `railway.json`. Si lo cambiás, cambiá también el número en `railway.json`.
4. Entrar a `/admin` con el usuario `admin` y la contraseña inicial, y cambiarla en "Cuenta". Si falta el volumen, el panel muestra un aviso.

### Otras opciones

- **Render / Fly.io**: servicio web desde este repo, con un disco persistente y las variables `DB_FILE` (ruta dentro del disco) y `TRUST_PROXY=1`.
- **Servidor propio (VPS)**: `npm install --omit=dev` y luego `npm start`, idealmente con `pm2` o `systemd` y detrás de Nginx/Caddy con HTTPS.
- **Docker**:

  ```bash
  docker build -t asistencia-limpieza .
  ```

  ```bash
  docker run -d -p 3000:3000 -v asistencia-data:/app/data -e TRUST_PROXY=1 asistencia-limpieza
  ```

### Copias de seguridad
Hacé una copia periódica del archivo de la base (por defecto `data/asistencia.db`). Lo más seguro es copiarlo con la app detenida, o usar:

```bash
sqlite3 data/asistencia.db ".backup respaldo.db"
```

---

## Para desarrolladores

```bash
npm run dev
```

```bash
npm test
```

- **Backend**: Node.js + Express 5 + SQLite (`better-sqlite3`). Las fechas se guardan en UTC y se muestran en `APP_TIMEZONE`.
- **Frontend**: HTML, CSS y JavaScript sin frameworks ni paso de compilación (`public/`).
- **Seguridad**: contraseñas con hash `scrypt`, sesión en cookie `HttpOnly` + `SameSite=Strict`, límite de intentos fallidos y cabeceras CSP.

```
src/
  server.js        arranque
  app.js           armado de Express
  config.js        variables de entorno
  db.js            esquema y migraciones SQLite
  auth.js          hashes, sesiones, límite de intentos
  time.js          zona horaria y formatos
  records.js       estados, reportes y CSV
  buildings.js     edificios (orden y lista para fichar)
  validate.js      validaciones
  routes/public.js API de fichaje
  routes/admin.js  API del panel
public/            pantallas (fichaje y administración)
test/              tests de la API
```
