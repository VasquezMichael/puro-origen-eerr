# Creación y contexto del EERR (EP-03)

## Modelo

La entidad `Eerr`, colección `eerr`, representa un contenedor mensual de una
sucursal. Su `_id` es un UUID v4 generado en el servidor, expuesto como `id`.
El índice primario de MongoDB garantiza su unicidad. `branchId` referencia el
ObjectId de Sucursal; `createdBy`, el ObjectId del usuario autenticado.

Identificador, sucursal, año, mes y creador son inmutables. `createdAt` registra
la fecha de creación y `updatedAt` la de modificación, mediante timestamps.
El esquema de EP-07 declara como destino el índice único parcial
`{ branchId: 1, year: -1, month: -1 }` con
`partialFilterExpression: { deletedAt: null }`. Impide dos EERR **activos** de la
misma sucursal, año y mes, incluso documentos legacy sin `deletedAt`. Un
histórico soft-deleted no ocupa la clave. El servicio comprueba duplicados
activos antes de escribir y convierte
también la colisión de índice concurrente en HTTP 409, sin detalles de MongoDB.
En bases existentes, el índice global previo debe sustituirse mediante el
rollout controlado descrito en [ARQUITECTURA.md](ARQUITECTURA.md); mientras
permanezca, seguirá bloqueando la recreación aunque el código ya filtre activos.

El estado de **carga** inicial es `loadStatus: "SIN_CARGAR"`. No representa cierre.
EP-07 PR 1 incorpora `lifecycleStatus: "OPEN" | "CLOSED"`, inicialmente OPEN,
independiente de la carga. Los documentos anteriores sin lifecycle se leen como
OPEN, `everClosed: false` y activos. No se migran registros existentes.
No hay categorías, ítems, importes, notas ni registros financieros ficticios.

## Calendario del negocio

La zona oficial es **`America/Argentina/Buenos_Aires`**, centralizada como regla
fija en `@puro-origen/domain`. No se configura mediante `.env` ni depende de la
zona horaria del navegador, servidor o sistema operativo.

El instante actual y la fecha de inicio persistida de la sucursal se convierten
primero al calendario de Buenos Aires con `Intl.DateTimeFormat`. Sus respectivos
años y meses determinan el último y primer período permitidos. Por ejemplo, un
inicio `2026-10-01T01:00:00Z` pertenece a septiembre del negocio, mientras que
`2026-10-01T03:00:00Z` pertenece a octubre. Se conservan las fechas persistidas;
no se ejecutan migraciones ni se modifican sucursales existentes.

Los EERR guardan `year` y `month` como números explícitos: no se construye un
timestamp para representar el período. Los timestamps de creación y actualización
siguen siendo instantes ISO. La vista de EERR muestra sus fechas en Buenos Aires.

La API utiliza un reloj inyectable y es la autoridad final. La web comparte la
utilidad para el mes inicial y la validación anticipada del formulario; cada POST
vuelve a validar el calendario y los permisos en el servidor. Las pruebas fijan
instantes explícitos y comprueban también el cambio de mes exacto y de año.

## Contratos HTTP

Todas las rutas requieren la cookie de sesión existente y revalidan el usuario
y sus asignaciones mediante el guard global. No se acepta un creador o permisos
enviados por el cliente.

| Método y ruta | Entrada | Resultado |
| --- | --- | --- |
| `POST /eerr` | JSON `{ "branchId": "123456789012345678901234", "year": 2026, "month": 8 }` (ejemplo ficticio) | 201, contenedor creado |
| `GET /eerr` | Sin filtros | Lista de EERR de todas las sucursales accesibles |
| `GET /eerr?branchId=…` | ObjectId de sucursal | Lista de esa sucursal, año/mes descendentes |
| `GET /eerr/context?year=2026&month=8` | Año y mes | Una entrada por cada sucursal accesible, incluso inactiva o sin EERR |
| `GET /eerr/:id` | UUID v4 | Contenedor accesible o 404 |
| `GET /eerr/capabilities` | Sin parámetros; requiere sesión | `{ "softDeleteEnabled": false }` por defecto. La API revalida permisos y estado en DELETE. |
| `POST /eerr/:id/close` | `{ "expectedRevision": 0 }` | EERR cerrado, revisión nueva y `pendingAmountCount` |
| `POST /eerr/:id/reopen` | `{ "expectedRevision": 1 }` | EERR reabierto, revisión nueva |
| `DELETE /eerr/:id` | `{ "expectedRevision": 0 }` | Soft delete y revisión nueva; deshabilitado por defecto |

Cada EERR público contiene `id`, `branchId`, `year`, `month`, `loadStatus`,
`lifecycleStatus`, `everClosed`, `closedAt`, `closedBy`, `deletedAt`, `deletedBy`,
`revision`, `createdBy`, `createdAt` y `updatedAt`. Las fechas se serializan en ISO 8601;
los campos de cierre/borrado ausentes se devuelven como `null`. Las consultas
públicas de contenedores omiten los soft-deleted.
No se exponen `__v` ni campos internos de Sucursal.

### Transiciones de ciclo de vida (EP-07 PR 2)

Administrador o Editor asignado pueden cerrar `OPEN → CLOSED` y reabrir
`CLOSED → OPEN`. Lector asignado recibe 403; un Editor no asignado recibe el
mismo 404 genérico que un UUID inexistente. Cada transición exige
`expectedRevision`, incrementa la revisión mediante CAS y registra exactamente
un evento en la misma transacción. Un estado incorrecto o una revisión obsoleta
devuelven 409. Un EERR inexistente, ajeno o soft-deleted devuelve 404 genérico.
`CLOSED` sigue siendo editable. Una edición efectiva produce un evento interno
`POST_CLOSE_EDIT` por EERR con `changedArea`, revisión anterior y nueva, y
`changedCount` opcional; no cambia la respuesta HTTP ni expone un endpoint de
auditoría. Al cerrar, `pendingAmountCount` cuenta únicamente importes activos
`SIN_CARGAR`, sin bloquear ni completar ceros. Al reabrir, `everClosed` continúa
en `true` y `closedAt/closedBy` conservan los datos del último cierre; el historial
completo está en eventos.

DELETE solo admite `OPEN` con `everClosed=false`; un cerrado o reabierto recibe
409. Guarda `deletedAt/deletedBy`, aumenta revisión y crea `EERR_DELETED`, sin
hard delete. `EERR_SOFT_DELETE_ENABLED` ausente o distinto de `true` produce
503 `EERR_SOFT_DELETE_DISABLED` sin leer ni escribir el EERR. Activarlo solo
después de la migración y verificación del índice parcial descritas en
[ARQUITECTURA.md](ARQUITECTURA.md). La bandera no sustituye esa verificación.

La web consulta esta capability pública para ofrecer DELETE solo cuando está
habilitado; no expone la variable de entorno. `lifecycleStatus` se muestra
separado de `loadStatus` en listados, detalle y Dashboard por sucursal. La API
emite el estado del EERR individual (legacy se interpreta como `OPEN`), sin
atribuir un lifecycle al consolidado.

En la perspectiva mensual, cada entrada contiene:

- Existente: `{ branch, exists: true, eerr: { id, ... } }`.
- Inexistente: `{ branch, exists: false, eerr: null }`.

La inexistencia nunca significa importes en cero. `SIN_CARGAR` describe un EERR
que sí existe; `exists: false` describe su ausencia. Consultar no crea registros.

## Validación y acceso

- El cuerpo de creación requiere números enteros: año 1–9999 y mes 1–12. No
  convierte strings, booleanos ni null a números. Las query strings admiten solo
  representaciones decimales enteras; rechazan parámetros repetidos o adicionales.
- La creación rechaza sucursal inexistente, inactiva, período futuro o anterior
  al mes de inicio. El mismo mes de inicio se admite aunque la fecha sea posterior
  al primer día de ese mes. La fecha inicial omitida en EP-02 sigue siendo la de creación.
- Administrador consulta todas las sucursales y crea en cualquiera activa.
  Editor consulta sus asignadas y crea en las activas donde es Editor.
  Lector consulta sus asignadas y no crea. El rol se evalúa para la sucursal concreta.
- Una sucursal inactiva conserva acceso a todos sus históricos. La web la marca
  como inactiva y no ofrece creación. La API vuelve a comprobar su estado al crear.
- En operaciones con `branchId`, una sucursal no asignada devuelve el mismo 403
  tanto si existe como si no: la autorización precede a la búsqueda. Al consultar
  UUID, el filtro de sucursales se aplica en la búsqueda; desconocido y ajeno
  devuelven el mismo 404. No se expone existencia de EERR ajenos.
- 400: entrada inválida o restricción de calendario/estado. 401: sesión ausente
  o inválida. 403: falta de permiso. 404: recurso no encontrado/accesible.
  409: contenedor duplicado.

## Interfaz y límites

`/eerr`, enlazado desde el panel inicial, ofrece las perspectivas por sucursal
y por mes, consulta de detalle, creación confirmada, prevención de doble envío
y mensajes de carga, éxito y error. No presenta importes ni totales.

EP-04 incorpora estructura financiera y clonación. EP-07 define cierre, reapertura
y eliminación. No existen PATCH, DELETE ni transiciones de EERR en EP-03.
Períodos futuros permanecen en el backlog, sin habilitación de creación.

Las pruebas montan módulos Nest con el guard y servicios reales, conexión
simulada y modelo en memoria. Verifican la colisión concurrente simulada y el índice
declarado en el esquema; no prueban un servidor MongoDB real ni escriben en Atlas.

## Estructura y carga manual (EP-04A)

Las rutas anteriores se conservan. `loadStatus` admite ahora SIN_CARGAR, PARCIAL
y CARGADO, calculados desde las celdas, sin estados de cierre. El detalle enlaza
la pantalla `/eerr/[id]`. No se calculan totales financieros.

Todas las rutas nuevas validan UUID v4, sesión, acceso y cuerpos estrictos sin
campos adicionales. Los nombres se normalizan; code/nodeId son generados por API.
Un EERR ajeno o inexistente devuelve 404. Lector consulta; Administrador y Editor
asignado editan también históricos de sucursales inactivas. No hay DELETE ni movimientos.

| Método y ruta (prefijo `/eerr/:id`) | Cuerpo | Respuesta |
| --- | --- | --- |
| GET `/structure` | — | 200 StructureResponse, sin escrituras |
| POST `/structure/initialize` | `{ expectedRevision }` | 201 StructureResponse; idempotente |
| POST `/items` | `{ expectedRevision, parentId, name, quantityEnabled?, unit? }` | 201 StructureResponse |
| PATCH `/items/:nodeId` | `{ expectedRevision, name }` | 200 StructureResponse |
| PUT `/items/:nodeId/amount` | `{ expectedRevision, state: "CARGADO", input: "1500,505" }` | 200, valor `"1500.51"` |
| PUT `/items/:nodeId/amount` | `{ expectedRevision, state: "SIN_CARGAR" }` | 200, entrada/valor null |
| POST `/categories/preview` | `{ expectedRevision, operation: "CREATE", parentCode, name }` | 201 CategoryPreviewResponse |
| POST `/categories/preview` | `{ expectedRevision, operation: "RENAME", code, name }` | 201 CategoryPreviewResponse |
| POST `/categories/confirm` | `{ expectedRevision, previewId, confirm: true }` | 201 StructureResponse |

`expectedRevision` es número entero no negativo; strings/null/fracciones se
rechazan. La carga admite cero mediante `input: "0"`; volver a SIN_CARGAR no
admite input, preserva el ítem e incrementa revisión. No se aceptan importes en
BLOCK/CATEGORY, resultados calculados del cliente, cantidad editable ni expresiones.

StructureResponse contiene `id`, `revision`, `structure` y `progress` con
`total`, `loaded`, `pending`, `status`. Un EERR previo sin estructura devuelve
`structure: null`, revisión 0 si estaba ausente, y progreso cero/SIN_CARGAR.
Esto no representa importes en cero. GET no prepara el EERR.

Un snapshot contiene schemaVersion, structureVersion, initializedAt ISO,
initializedBy y nodes. Cada nodo contiene nodeId, code, parentId, position, name y
kind (BLOCK/CATEGORY/ITEM). ITEM agrega quantityEnabled, unit opcional y amount:

```json
{
  "state": "CARGADO",
  "input": "0",
  "value": "0.00",
  "currency": "ARS",
  "scale": 2
}
```

Para SIN_CARGAR, input y value son null. Decimal128 nunca se expone como objeto
BSON: value siempre es string canónico con punto y dos decimales, o null.
La API aplica la política monetaria de DECISIONES.md, máximo `999999999999.99` ARS.
No hay separadores de miles. Entrada limitada a 80 caracteres; solo dígitos con
separador decimal opcional y dígitos a ambos lados. ROUND_HALF_UP es exacto con BigInt.

Las raíces tienen códigos reservados terminados en 001, 002 y 003 respectivamente:
`00000000-0000-4000-8000-000000000001`, `00000000-0000-4000-8000-000000000002`,
`00000000-0000-4000-8000-000000000003`. Categorías usan parentCode en la plantilla;
los snapshots traducen a parentId local. Los nombres se conservan por período.

La vista previa devuelve previewId, operación, nombre, padre global (code/name),
año/mes, expiresAt, affected, initialized, uninitialized y warning de alcance global.
No devuelve IDs ni nombres de sucursales ajenas, nodos locales, importes ni revisiones
internas de otros EERR. Dura cinco minutos; la confirmación está ligada al mismo
usuario y EERR. Cambiar plantilla, conjunto de EERR o revisiones invalida la vista
previa. Renombrar conserva identidades, valores y relaciones; solo afecta ese mes/año.

Los EERR sin estructura se cuentan, pero no se modifican por una publicación.
Reciben las categorías al prepararse explícitamente. Inicialización y publicación
se coordinan por plantilla dentro de transacciones. Las revisiones de los snapshots
se comparan e incrementan atómicamente, evitando sobrescribir ediciones concurrentes.

Errores: 400 entrada/invariante inválida; 401 sesión; 403 falta de edición;
404 no accesible; 409 revisión o preview obsoleta/vencida/utilizada/conflicto de
estructura; 503 entorno sin transacciones. Un conflicto de otro EERR se informa
sin revelar su información. No hay fallback de escrituras parciales.

## Verificación de EP-04A y validación manual

Pruebas de dominio: raíces, ciclos, padres, duplicados, código estable, progreso,
coma/punto, redondeo, límites y literales rechazados. HTTP usa guard y servicios
reales con persistencia en memoria; cubre permisos, historial inactivo, revisión,
publicación limitada al año/mes, previews y rollback simulado. Esquemas se construyen
sin metadatos ni conexión. La web prueba preservación de borradores y revisión.

La integración opcional `npm run test:integration:structure --workspace=api`
utiliza un mongod local indicado por MONGOD_BINARY y lanza su propio replica set
temporal en loopback. Verifica Decimal128, CAS, inicialización concurrente y rollback
real. No forma parte del check ni del CI sin MongoDB. No importa AppModule ni usa .env.
En EP-04A no existía PLAN_PRUEBAS.md; EP-04B1 incorpora ese plan con la cobertura
ampliada y mantiene las comprobaciones anteriores.

EP-03 y la funcionalidad principal de EP-04A fueron validados manualmente según
confirmación del usuario. EP-04B1 requiere validación funcional manual posterior. Los EERR de Calle 59
de agosto y septiembre no se modifican durante desarrollo ni por el merge.
Después del merge, preparar septiembre es una acción manual del usuario.
No ejecutar bootstrap ni cambiar al administrador. Agosto se elimina recién en EP-07.

Mutaciones manuales de EP-04A: ROUND_HALF_UP, cero cargado, nombre de raíz,
ITEM como padre, permiso Editor, expiración y revisiones globales, filtro CAS,
filtro mensual, timestamps de inicialización, atomicidad transaccional y
preservación de borradores. Las doce fueron detectadas y restauradas. La prueba
CAS usa una barrera para que ambas solicitudes lean la misma revisión antes de
competir en la escritura, evitando que el orden temporal oculte una regresión.


## Extensiones compatibles EP-04B1

Prevalecen sobre las restricciones históricas de EP-04A de las secciones anteriores.
PUT amount conserva ruta/cuerpo; input admite la gramática de DECISIONES.md y
hasta EXPRESSION_LIMITS.length (256) caracteres. Ejemplo:
`{ "expectedRevision": 2, "state": "CARGADO", "input": " (1000 + 500) / 3 " }`
produce input `"(1000 + 500) / 3"` y value `"500.00"`. El cliente no puede enviar
value, resultado ni expresión por otro campo. Cero usa input `"0"`; SIN_CARGAR
no admite input (ni null) y deja input/value null. Resultados en Decimal128, API strings.

| Método y ruta, prefijo /eerr/:id | Cuerpo | Resultado |
| --- | --- | --- |
| PUT /items/:nodeId/quantity | `{ expectedRevision, state: "CARGADO", input: "12" }` | quantity `{ state: "CARGADO", value: "12" }` |
| PUT /items/:nodeId/quantity | `{ expectedRevision, state: "SIN_CARGAR" }` | quantity `{ state: "SIN_CARGAR", value: null }` |
| PUT /items/:nodeId/note | `{ expectedRevision, note: "Texto" }` | nota local en node.note; vacío elimina |
| PUT /note | `{ expectedRevision, note: "Texto general" }` | nota general; vacío elimina |

Todas responden 200 StructureResponse; cantidad cero usa input `"0"`. Las rutas
requieren UUID v4 de EERR/nodo y revisión numérica entera 0..MAX_SAFE_INTEGER.
DTO estrictos, sin campos extra. input de cantidad es string de hasta 12 dígitos;
nota siempre string, no null. Cada escritura aplica rango/longitud también en dominio.
BLOCK/CATEGORY no admiten cantidad ni nota de ítem. Permisos y errores HTTP se
conservan: 400 entrada inválida, 401 sesión, 403 Lector, 404 ajeno/inexistente,
409 CAS obsoleto. No se devuelven detalles internos de persistencia.

StructureResponse agrega note (string o null) para el período. Los nodos pueden
incluir quantity y note; ausencia de quantity equivale a SIN_CARGAR, ausencia de
note a sin nota. Se conservan opcionales para no persistir defaults durante otras
ediciones. amount.input histórico ausente se expone null; value no se recalcula.
La nota general puede editarse sin preparar estructura. El progreso depende solo
de amount.state. Campos locales se preservan al publicar categorías globales.
La marca histórica quantityEnabled se conserva, pero la cantidad opcional está
disponible para todos los ítems en el alcance EP-04B1.

GET no ejecuta migraciones ni escrituras. No se toca Atlas para verificar estos
contratos. Plan actualizado en [PLAN_PRUEBAS.md](PLAN_PRUEBAS.md).

## Archivo recuperable EP-04UX.1

| Método y ruta, prefijo /eerr/:id | Cuerpo estricto | Respuesta |
| --- | --- | --- |
| PATCH /items/:nodeId/archive | `{ expectedRevision }` | 200 StructureResponse |
| PATCH /items/:nodeId/restore | `{ expectedRevision }` | 200 StructureResponse |

Ambos identificadores deben ser UUID v4. expectedRevision es entero numérico
0..MAX_SAFE_INTEGER; se rechazan campos adicionales. Solo ITEM: bloques y categorías
no admiten estas operaciones. 400 para nodo/transición/padre inválido, 401 sin sesión,
403 Lector, 404 EERR ajeno/inexistente, 409 revisión obsoleta. Administrador y Editor
asignado están autorizados, incluso en sucursales inactivas. Sin endpoints DELETE.

StructureResponse.structure.nodes conserva activos y archivados. El campo opcional
archive tiene `state: "ARCHIVED" | "ACTIVE"`, `at: string ISO` y `by: string` del actor.
Ausencia significa activo histórico; no hay migración durante GET. El helper de dominio
isArchived centraliza esta interpretación. Restaurar conserva at/by del último archivo.
progress excluye todos los archivados, cargados y pendientes, y vuelve a incluirlos
al restaurar. Mientras estén archivados se rechazan rename, amount, quantity y note.

Archivo/restauración actualizan atómicamente solo metadata, loadStatus y revisión;
conservan el snapshot restante, BSON/Decimal128 y timestamps originales. No crean
nodos ni cambian padre, posición, código, cantidad, expresión o notas. Comparten CAS
con todas las escrituras anteriores; conflictos no reintentan ni sobrescriben.
No hay cambios en catálogo global, otros EERR o períodos. Se conservan las restricciones
de unicidad del árbol, incluidos archivados. Publicar categorías preserva su estado.

## Movimientos EP-04B2

Prefijo `/eerr/:id`:

| Método y ruta | Cuerpo estricto | Respuesta |
| --- | --- | --- |
| PATCH /items/:nodeId/move | `{ expectedRevision, parentId, position }` | StructureResponse |
| POST /categories/move/preview | `{ expectedRevision, nodeId, parentId, position }` | CategoryMovePreviewResponse |
| POST /categories/move/confirm | `{ expectedRevision, previewId, confirm: true }` | StructureResponse |

UUID v4 para identificadores; posición entera 0..999, validada además contra hermanos
reales tras retirar el origen. Categorías: índice entre categorías; ítems: índice
entre hermanos activos. La UI presenta posiciones desde 1. Se rechazan campos extra,
identidades/códigos/bloques/valores financieros enviados como reemplazo del snapshot.

Preview incluye previewId, name, year/month, expiresAt, from/to (code/name/position),
block, affected/initialized/uninitialized, accessibleEerrs, warning y noOp. Solo revela
IDs de EERR accesibles; ajenos aparecen en conteos. No modifica estructura. Confirmación
verifica actor, origen, operación, vencimiento, revisión de plantilla y todos los EERR.
Preview de MOVE no sirve en confirmación de crear/renombrar, ni viceversa.

400: destino, tipo, ciclo, profundidad o posición inválidos; 401: sin sesión; 403:
Lector; 404: EERR inexistente/ajeno; 409: revisión/preview obsoleto o snapshots globales
incoherentes. Se conserva el régimen de permisos anterior. La publicación es todo o
nada y solo del período seleccionado. Un no-op no cambia el EERR ni la plantilla.

Archivo normaliza posiciones activas; restauración inserta y desplaza hermanos activos
sin reescribir BSON financiero. Esto reemplaza únicamente la conservación absoluta de
posiciones descrita en EP-04UX.1: el archivado conserva su posición de recuperación;
los activos deben mantener posiciones únicas. Nombre/código siguen siendo únicos.

## Clonación EP-04C1

Prefijo `/eerr/:id`, UUID v4:

| Método y ruta | Cuerpo | Respuesta |
| --- | --- | --- |
| GET /clone-sources?mode=ESTRUCTURA\|ESTRUCTURA_Y_VALORES | Query `mode` opcional; por defecto `ESTRUCTURA_Y_VALORES` | CloneSource[] ordenado por API |
| POST /clone/preview | `{ sourceEerrId, mode }` | ClonePreviewResponse |
| POST /clone/confirm | `{ sourceEerrId, mode, previewToken, confirmCrossBranchValues? }` | StructureResponse |

mode: ESTRUCTURA o ESTRUCTURA_Y_VALORES. DTO estricto rechaza campos extra, UUID inválido,
modo desconocido, token vacío/excesivo y consentimiento no booleano. Nunca acepta nodos,
importes calculados, identidades nuevas, timestamps ni revisiones arbitrarias del cliente.
Token válido cinco minutos y ligado a actor/origen/destino/modo/revisiones/contenido.

CloneSource: id, branchId, branchName, year/month, loadStatus, initialized=true, categories,
items, loadedAmounts, sameBranch/samePeriod. Solo accesibles, válidos, preparados y
distintos del destino. En modo `ESTRUCTURA` se admiten orígenes posteriores al
destino hasta el mes de negocio actual; con valores solo hasta el período destino.
Ningún modo admite un destino futuro. GET nunca escribe; Lector puede listar consultables.

Preview: source/destination (contextos), mode, counts (blocks/categories/items,
loadedAmounts/loadedQuantities, zeroAmounts/zeroQuantities, unloadedAmounts/unloadedQuantities),
destinationCategories, compatible, issues, seedTemplate, crossBranchWarning,
laterPeriodWarning, included,
excluded, revisions (source/destination/template), previewToken nullable y expiresAt.
`laterPeriodWarning` informa la copia exclusiva de estructura desde un período
posterior; no exige consentimiento adicional. La plantilla del destino conserva
su autoridad y una incompatibilidad sigue impidiendo generar el token.
Incompatibilidad devuelve preview sin token y confirmación bloqueada. Fuente inconsistente
no se corrige automáticamente. Plantilla existente puede contener categorías adicionales
u otro orden; conserva nombres y parentescos autoritativos. Ausencia de categoría requerida
o cambio de parentesco/bloque impide clonar. Solo ausencia real de plantilla permite semilla.

Confirmar exige permiso de edición destino y lectura origen, revalida elegibilidad,
revisiones y plantilla dentro de transacción, y confirma valores entre sucursales solo
con true explícito. CAS exige destino sin estructura/nota/revisión previa. Conserva
createdAt/createdBy del contenedor, actualiza updatedAt y metadata de inicialización;
revision pasa a 1. No modifica origen ni otros EERR y no crea período ni sucursal.

400: DTO, selección o consentimiento inválidos; 401: sesión; 403: sin edición; 404:
EERR inaccesible/inexistente; 409: destino no elegible, token vencido/modificado, revisión
o plantilla cambiada. Si un token válido pierde acceso o su origen deja de existir,
la confirmación también devuelve 409 sin revelar información adicional. Reintentar
tras éxito devuelve conflicto sin sobrescribir.

## EP-04C2 — importación

- `GET /eerr/:id/import/template?format=csv|xlsx`: descarga binaria autenticada
  para Admin/Editor/Lector autorizado; exige estructura inicializada.
- `POST /eerr/:id/import/preview`: multipart con único campo `file`; Admin/Editor.
  Sin escrituras. Devuelve destination, fileName, format, revision, structuralRevision,
  readRows, changedFields, unchangedFields, affectedItems, rows (before/after/changed),
  issues (row/field/message), warnings, previewToken nullable y expiresAt.
- `POST /eerr/:id/import/confirm`: multipart `file` idéntico y `previewToken`.
  Devuelve result (StructureResponse), affectedItems y changedFields.

Máximo 2 MiB, un archivo, 1000 filas/2000 cambios; no otros campos multipart.
Columnas CSV: eerr_id;revision_estructura;codigo_item;item;ruta;importe_o_expresion;cantidad.
CSV UTF-8/BOM, punto y coma, comillas dobles escapadas. XLSX exige Instrucciones y
Carga, sin fórmulas/contenido activo; metadatos de ambas hojas deben coincidir.
En XLSX, `importe_o_expresion` debe ser una celda de texto para preservar el
literal decimal exacto; cualquier celda numérica, incluso 0, aparece como error
de fila y campo en el preview e impide confirmar el lote. Se debe cambiar el
formato a Texto y volver a ingresar el valor. Cantidad admite enteros válidos
según el rango del dominio. CSV conserva vacío/0/SIN_CARGAR y expresiones.
revision_estructura es un sello firmado opaco: no editar. Nombre/ruta no identifican.

400: archivo/DTO/metadatos inválidos o estructura ausente; 401: sesión ausente;
403: no Editor; 404: EERR no accesible/existente; 409: sello/token/revisión obsoletos
o alterados; 413: límite de archivo/expansión/hojas/filas/celdas. Errores semánticos
por fila se devuelven en el preview sin token; nunca se aplica el subconjunto válido.
Confirmación revalida acceso, hash del archivo, identidad, operaciones y revisión
dentro de transacción. Un ganador por CAS; reintento tras éxito devuelve 409.
No-op no produce token ni escritura. Notas y estructura permanecen intactas.

## EP-04C3 — completar importes pendientes

Prefijo `/eerr/:id/amounts/complete-pending`, UUID v4 y sesión existente:

| Método y ruta | Cuerpo estricto | Resultado |
| --- | --- | --- |
| POST /preview | `{}` | CompletePendingPreviewResponse |
| POST /confirm | `{ previewToken }` | CompletePendingConfirmResponse |

Preview devuelve destination (id/branchId/branchName/year/month), revision, before/after
(total/loaded/pending/status), affected (nodeId/code/name/block/path), previewToken
nullable y expiresAt. No escribe. Confirmar devuelve result (StructureResponse) y
affectedItems. Token hasta 4096 caracteres, ligado a actor/operación/EERR/revisión/
huella/plan durante cinco minutos. No admite nodeIds, valores ni selección del cliente.

Admin y Editor asignado, incluidos históricos inactivos; Lector 403, ajeno/inexistente
404, sesión inválida 401. EERR sin estructura/DTO inválido: 400; revisión, token o
contenido cambiado: 409. Sin transacciones se conserva el 503 del repositorio.

Cada importe pendiente activo pasa a CARGADO, input null, value "0.00" (Decimal128),
currency ARS, scale 2. No cambia cantidades ni notas. Solo avanzan revision, updatedAt
y el estado de carga calculado; no existe transición de cierre. No-op no emite token
ni escribe. La confirmación revalida y recalcula dentro de transacción/CAS; un solo
envío puede aplicar y todos los demás son conflictos sin escrituras parciales.

## EP-05A.1 — GET /eerr/:id/analysis

Requiere sesión y UUID v4. Admin, Editor y Lector con acceso a la sucursal reciben
200, incluso en históricos inactivos. ID ajeno o inexistente: 404; UUID inválido:
400; sesión ausente: 401. No inicializa ni escribe. Responde a partir de un único
documento EERR y contiene `eerrId`, `sourceRevision`, `calculationVersion: 1`,
`initialized`, `currency: "ARS"`, `blocks`, `categories` y `metrics`.

Los bloques siguen el orden fijo Ingresos/Costos/Gastos, identificado por `code`.
Cada bloque y categoría incluye `nodeId`, `code`, nombre histórico, `status`,
`value` (string ARS con dos decimales o null) y `completeness` con loadedCount,
pendingCount, totalCount y completenessPercent (string con dos decimales o null
si no hay ítems). La categoría también incluye parentNodeId, parentCode,
depth desde el bloque (=1 para categoría directa) y position. Los conteos de
padre e hijo se superponen: no deben sumarse entre sí. EMPTY: sin ítems/value null;
PENDING: ninguno cargado/value null; PARTIAL: suma conocida; COMPLETE: total
definitivo, incluido `"0.00"`.

`metrics` contiene grossMargin, grossMarginPercent, netResult y netResultPercent.
Cada una lleva status COMPLETE, BLOCKED o NOT_CALCULABLE; value string o null;
unit ARS o PERCENT; reason null, UNINITIALIZED, PENDING_INPUTS, EMPTY_INPUT o
ZERO_DENOMINATOR. Los porcentajes son strings canónicos de cuatro decimales sin
símbolo %. Sin estructura: 200, initialized false, bloques/categorías vacíos y
cuatro métricas bloqueadas con UNINITIALIZED. Datos persistidos incoherentes:
500 con `code: "INVALID_PERSISTED_DATA"` y mensaje estable, sin detalles internos.
No hay ETag, caché, escrituras ni resultados persistidos.

## EP-05B.1 — PUT /eerr/:id/sales-goal y análisis extendido

Requiere sesión, UUID v4 y EERR inicializado. Admin y Editor asignado escriben,
incluidos históricos inactivos; Lector recibe 403; ajeno/inexistente 404.
Body estricto: `{ "expectedRevision": 12, "goal": { "mode":
"NET_MARGIN_PERCENT", "value": "10.0000" } }`, o modo `NET_PROFIT_AMOUNT`
con valor `"2000000.00"`, o `"goal": null` para eliminar. No admite campos
adicionales ni Number. El porcentaje tiene hasta cuatro decimales y es menor
que 100; el monto tiene hasta dos y no supera 999999999999.99. Se completan
ceros a escala canónica. Devuelve `{ eerrId, revision, salesGoal }`, donde la
meta incluye `updatedAt` ISO y `updatedBy` (ID textual del usuario). La misma
meta canónica es no-op sin nueva revisión ni timestamps. Revisión obsoleta: 409;
contrato o estructura ausente: 400.

`GET /eerr/:id/analysis` conserva los campos EP-05A y agrega `salesGoal` (null
en documentos antiguos) y `projections`: `breakEvenSales`, `targetSales` y
`targetReference`. Cada métrica tiene status, value string/null, unit y reason;
la referencia añade type de la modalidad alternativa o null sin meta. Los
motivos nuevos son UNINITIALIZED, PENDING_INPUTS, EMPTY_INPUT, ZERO_REVENUE,
NON_POSITIVE_CONTRIBUTION_MARGIN, GOAL_NOT_CONFIGURED,
TARGET_MARGIN_UNATTAINABLE y ZERO_DENOMINATOR. El margen objetivo de al menos 100 %
produce `TARGET_MARGIN_UNATTAINABLE` en el motor; la API no permite guardarlo y
un margen válido no se bloquea por superar la contribución observada. Los motivos
de bloqueo dejan la métrica sin valor;
ZERO_DENOMINATOR en la referencia es NOT_CALCULABLE. Punto de equilibrio y
objetivo tienen dos decimales y techo al centavo; referencia usa HALF_UP. La
respuesta indica `calculationVersion: 3` y `sourceRevision`; GET no escribe.
El Punto de Equilibrio y la meta por resultado mantienen la tasa observada
Costos/Ingresos; el objetivo por margen usa `(Costos + Gastos)/(1 − margen)`.

## GRF-01 — GET /analytics/charts/series

Consulta de solo lectura para series históricas. Requiere sesión. Parámetros:

| Parámetro | Regla |
| --- | --- |
| `scope` | `BRANCH` o `CONSOLIDATED` (obligatorio). |
| `branchId` | ID Mongo de una sucursal legible; obligatorio solo para `BRANCH`. |
| `branchIds` | Filtro opcional en `CONSOLIDATED`, como parámetros repetidos (`branchIds=id1&branchIds=id2`). Sin CSV, duplicados ni IDs no autorizados. |
| `fromYear`, `fromMonth`, `toYear`, `toMonth` | Calendario inclusivo del negocio. Año 1–9999, mes 1–12, orden ascendente, máximo 24 meses y fin no posterior al mes actual de Buenos Aires. |

Ejemplo: `GET /analytics/charts/series?scope=CONSOLIDATED&fromYear=2026&fromMonth=8&toYear=2026&toMonth=9&branchIds=111111111111111111111111&branchIds=222222222222222222222222`.

La respuesta contiene `scope`, `effectiveScope`, `from`, `to`, `timezone`, `calculationVersion`, `includedBranches`, `sourceSignature` y `months[]`. `effectiveScope.type` conserva `GLOBAL` para Admin sin filtro y `ACCESSIBLE` para Editor/Lector sin filtro; usa `FILTERED` cuando hay selección explícita, incluso si el solicitante es Admin. `baseType` conserva `GLOBAL` o `ACCESSIBLE`; `authorizedCount` cuenta todas las sucursales autorizadas y `includedCount` solo las seleccionadas. `expectedCount` refleja el primer mes para compatibilidad con el alcance existente; `months[].coverage` es la fuente para la cobertura de cada mes. Por ejemplo, un Admin con cuatro sucursales que filtra dos recibe `{ "type": "FILTERED", "baseType": "GLOBAL", "authorizedCount": 4, "includedCount": 2 }`, nunca `type: GLOBAL`.

Cada mes contiene `year`, `month`, `status`, `coverage`, `sources` (ID de EERR y revisión por sucursal), `branches[]`, `consolidated` y `consolidatedCategories[]`. Cada sucursal incluye sus métricas y categorías. Las métricas usan los objetos `status/value/unit/reason` del motor; `null` nunca se reemplaza por cero. `consolidated` es `null` en perspectiva `BRANCH`. La meta consolidada usa el margen transitorio existente por defecto (20 %), nunca las metas locales. Las sucursales devueltas son exclusivamente las autorizadas y seleccionadas.

Ejemplo reducido de un mes sin EERR: `{ "year": 2026, "month": 8, "status": "MISSING", "branches": [{ "branchId": "...", "status": "NO_EERR", "metrics": null, "categories": [] }], "consolidated": null }`. El objeto real incluye cobertura, fuentes y categorías históricas ausentes. Un mes con EERR completo expone, por ejemplo, `branches[0].metrics.income = { "status": "COMPLETE", "value": "100.00", "unit": "ARS", "reason": null }`. Los estados mensuales son `COMPLETE`, `PARTIAL`, `MISSING`, `INVALID` y `EXCLUDED`; la no calculabilidad de una métrica se expresa en su propio `status: NOT_CALCULABLE` y `reason`, sin convertir todo el mes en inválido.

Las categorías conservan `categoryCode`, `parentCode`, `blockCode` y el nombre histórico de cada fuente. `seriesKey` identifica la combinación de esos tres códigos (serializada como arreglo JSON); es la clave que deben usar los futuros gráficos para alinear puntos entre meses. Si un mismo código cambia de padre o bloque, aparecen dos series: cada una conserva sus meses válidos y marca `MISSING` donde esa identidad no existía. El mero cambio histórico no invalida los datos. Si dos sucursales del mismo mes usan ese código bajo identidades distintas, ambas categorías consolidadas quedan `INVALID` y sin importe, mientras los puntos individuales permanecen válidos. Un importe pendiente/parcial se devuelve con `value: null`. Los ítems archivados son excluidos por el calculation engine. Las categorías con un mismo nombre y códigos distintos permanecen separadas.

La API consulta los EERR activos de los meses solicitados en un lote acotado, calcula con `calculateEerr`, `aggregateEerr` y `calculateConsolidatedGoal`, vuelve a leer permisos/población/revisiones y compara firmas. Reintenta una vez; si no obtiene una vista coherente responde `409 ANALYTICS_SOURCES_CHANGED`. No persiste derivados. Un filtro de sucursal no autorizada responde 404 sin revelar datos.

**Decisiones pendientes para GRF-03/04:** definir si un subtotal de categoría parcialmente cargada debe mostrarse además del estado pendiente; GRF-01 devuelve `null` para evitar que parezca definitivo. El nombre histórico en una categoría consolidada proviene de la primera fuente autorizada en orden estable; un futuro selector visual puede presentar variantes de nombre sin alterar la identidad `seriesKey`.

## EP-06A.1 — GET /analytics/dashboard

`GET /analytics/dashboard?year=2026&month=9` requiere sesión. Admite solamente
un año entero 1–9999 y un mes entero 1–12, una vez cada uno; rechaza campos
extra, representaciones ambiguas y parámetros repetidos. Admin recibe el
alcance global. Editor/Lector reciben solo sucursales asignadas, incluidas
inactivas con EERR históricos. Máximo 200 sucursales accesibles por respuesta;
superarlo devuelve 400 sin cálculo parcial. Una sesión inválida devuelve 401.

La respuesta contiene `year`, `month`, `timezone`, `calculationVersion`, `scope`,
`coverage`, `consolidated`, `branches`, `sources` y `sourceSignature`. `scope`
incluye tipo `GLOBAL` o `ACCESSIBLE`, etiqueta y conteos autorizado/esperado.
`coverage` separa expected, withEerr, withoutEerr, complete, partial, pending,
empty, uninitialized, inactiveWithHistory, inactiveWithoutHistory y
excludedNotStarted. Los conteos de carga son disjuntos y se refieren a fuentes
esperadas. `branches` enumera únicamente sucursales autorizadas con nombre,
estado, clasificación temporal, eerrId/revision o null, loadStatus, estado del
análisis, motivo y métricas individuales disponibles. `sources` ordena por
branchId cada sucursal autorizada, con eerrId/revision o null.

`consolidated` incluye estado COMPLETE/PARTIAL/PENDING/EMPTY, `definitive`,
`includedCount`, `expectedCount`, etiqueta, bases income/costs/expenses,
grossMargin y porcentaje, netResult y porcentaje, breakEvenSales y
un objetivo consolidado transitorio en `targetSales`. Cada métrica lleva status, value string/null, unit y
reason. Dinero usa dos decimales; porcentajes, cuatro. Sin ninguna fuente
completa, las bases tienen motivo NO_COMPLETE_SOURCES. Si el alcance está
incompleto, solo las bases de EERR completos contienen valores: derivados y
equilibrio son null con INCOMPLETE_SCOPE. El equilibrio completo puede estar
bloqueado por ZERO_REVENUE o NON_POSITIVE_CONTRIBUTION_MARGIN. La explicación
del supuesto de mezcla observada aparece únicamente si es calculable.

La población usa el mes de inicio actual en America/Argentina/Buenos_Aires.
Una activa posterior al mes se excluye; una inactiva entra solo con EERR del
mes. Editar la fecha de inicio cambia potencialmente cobertura histórica.
No se suman derivados ni metas locales; el objetivo consolidado se calcula por separado sobre las bases definitivas.

La API lee fuentes en lote, calcula sin escritura y vuelve a verificar membresía,
metadatos de sucursales, IDs, revisiones y ausencias. Reintenta una vez. Si
vuelven a cambiar responde 409 con `ANALYTICS_SOURCES_CHANGED`; una fuente
persistida inválida responde 500 con `INVALID_PERSISTED_DATA`. La firma SHA-256
es determinista sobre período, alcance autorizado, clasificación, fuentes
ordenadas y versión de cálculo. No autoriza acceso ni sustituye la verificación.
No hay caché ni derivados almacenados.

## EP-06B.1 -- comparaciones financieras

Las consultas requieren cookie de sesión y aplican el alcance autorizado (Administrador global; Editor y Lector solo sucursales asignadas). `year` y `month` son enteros obligatorios; en comparaciones temporales también `referenceYear` y `referenceMonth`. No se infiere la referencia en API. La web EP-06B.2 propone el mes anterior y permite elegirlo manualmente. La zona del calendario es `America/Argentina/Buenos_Aires`; los períodos son año/mes, sin timestamps.

| Ruta GET | Resultado |
| --- | --- |
| `/analytics/branches/:branchId/period-comparison?year=&month=&referenceYear=&referenceMonth=` | Misma sucursal, dos períodos. |
| `/analytics/branches?year=&month=` | Tabla ordenada de sucursales autorizadas, sin ranking. |
| `/analytics/branches/compare?year=&month=&branchId=&referenceBranchId=` | Dos sucursales distintas del mismo período. |
| `/analytics/consolidated/compare?year=&month=&referenceYear=&referenceMonth=` | Dos consolidados, cobertura y cambios de población. |

La orientación `CURRENT_MINUS_REFERENCE` significa actual menos referencia. Las ocho métricas son ingresos, costos, margen bruto, margen bruto %, gastos generales, resultado neto, resultado neto % y punto de equilibrio. Cada métrica expone `current`, `reference`, `absoluteDifference` (ARS con dos decimales), `percentagePointDifference` (solo porcentajes, cuatro decimales), `relativeVariation` (cuatro decimales), `unit`, `status` y `reason`. La variación relativa solo existe para referencia monetaria positiva; referencia cero o negativa devuelve `REFERENCE_NOT_POSITIVE` sin porcentaje ficticio. El cálculo utiliza BigInt y ROUND_HALF_UP.

Fuentes ausentes, sin inicializar, vacías, pendientes, parciales o inválidas bloquean la comparación. La tabla expone las métricas disponibles de cada fuente parcial, pero la comparación financiera sigue bloqueada. Un consolidado subtotal entrega cobertura e `invalidSources`, pero no diferencias financieras definitivas. Las respuestas incluyen `timezone`, `scope`, `calculationVersion`, revisiones de fuente y `sourceSignature` por período cuando hay dos. La segunda validación cubre permisos y ambos conjuntos; si cambian dos veces responde 409 `ANALYTICS_SOURCES_CHANGED`. Un ID ajeno devuelve 404 genérico. EP-06B.1 no incluía comparación de metas ni semáforos; su extensión local se documenta abajo. No hay escrituras, series ni gráficos.

## EP-06: comparación temporal de ítems y cantidades

`GET /analytics/branches/:branchId/period-comparison` conserva sus métricas financieras y agrega `itemComparison`. La [definición OpenAPI](openapi-analytics-items.yaml) tipa la extensión. Es `null` cuando uno de los dos EERR no tiene estructura válida; el estado de cada fuente ya está en `current.branch` y `reference.branch`. No se compara por `nodeId` ni por nombre: `code` es la identidad transversal. Cada lado conserva su `nodeId` interno. La API vuelve a validar permisos, revisiones y población como antes; no escribe ni guarda derivados.

`itemComparison.periods` ordena los dos períodos seleccionados cronológicamente, aunque `current` y `reference` se reciban invertidos o no sean consecutivos. Su orientación propia es `LATER_MINUS_EARLIER`. La unión de códigos incluye ítems que solo estaban en el período anterior; aparecen al final y `inReferenceStructure: false` señala que no integran el snapshot más reciente. El nombre, padre y `path` visual provienen del snapshot más reciente que contiene el código. Los nodos archivados siguen presentes en el snapshot y se marcan explícitamente; no se borran del análisis histórico.

Cada importe distingue `NO_EXISTIA` (ítem ausente), `SIN_CARGAR` (celda pendiente) y `CARGADO` (incluido `0.00`). Las cantidades añaden `NO_APLICA` cuando el ítem existe pero no maneja cantidad. `amountVariation` y `quantityVariation` exponen por separado `absoluteChange` y `percentageChange`, cada uno con `status`, `value` y `reason`. Con dos valores cargados, la referencia cero conserva `absoluteChange: COMPLETE` y devuelve `percentageChange: NOT_CALCULABLE` con `REFERENCE_ZERO`. Una referencia `SIN_CARGAR` o `NO_EXISTIA` bloquea la diferencia absoluta y marca el porcentaje `NOT_CALCULABLE`, con el motivo específico. Si cambió la unidad de un mismo código, se muestran ambas cantidades pero `UNIT_MISMATCH` impide ambas variaciones. Nunca se suman unidades entre conceptos. La extensión de ítems no incorpora metas ni semáforos; la extensión local posterior se documenta abajo. La web interpreta una respuesta antigua sin `itemComparison` como `null` y muestra el estado no disponible, sin descartar las métricas financieras.

## EP-06: metas locales en análisis y analytics

`GET /eerr/:id/analysis` agrega a `projections` `targetDifference`, `targetCompliance` y `trafficLight`, junto al `targetSales` existente. Los resultados numéricos usan `status`, `value`, `unit` y `reason`; el semáforo usa `status`, `value` (`RED`, `YELLOW`, `GREEN`, `NEUTRAL`) y `reason`. `TARGET_MARGIN_UNATTAINABLE` permanece en el contrato para entradas de al menos 100 % procesadas directamente por el motor y respuestas antiguas, no para márgenes válidos superiores a la contribución observada. Con objetivo cero o negativo, la diferencia absoluta sigue disponible, el cumplimiento es `NOT_CALCULABLE` y el semáforo es `NEUTRAL`; ambos llevan `NON_POSITIVE_TARGET`.

`GET /analytics/dashboard` expone `goalIndicators` por sucursal esperada con EERR, sin modificar sus metas locales. La comparación temporal de una sucursal incluye esos indicadores por lado y `goalComparison` para las tres métricas numéricas. Las ocho métricas financieras previas y `itemComparison` no cambian. El OpenAPI temporal completo está en `openapi-analytics-items.yaml`. La comparación entre sucursales no añade diferencias de metas.

## EP-06: objetivo consolidado transitorio

`GET /analytics/dashboard?year=2026&month=9&targetNetMargin=0.20` acepta el margen consolidado opcional como fracción decimal no negativa hasta `999.9999`: admite enteros como `0` y `1` o entre una y cuatro cifras decimales; por defecto usa `0.20`. La respuesta normaliza `consolidated.targetNetMargin` a cuatro decimales (`0.2000`) y agrega `targetSales`, `targetDifference`, `targetCompliance` y `trafficLight`. El margen igual o mayor que uno llega al motor y devuelve `TARGET_MARGIN_UNATTAINABLE` aun si la base es incompleta; con margen válido se evalúa la cobertura antes de calcular el objetivo. No se guarda ni se infiere de metas locales. Solo se calcula un objetivo definitivo con cobertura completa; con subtotal, las métricas quedan bloqueadas y el semáforo neutral. La web conserva las métricas financieras de una respuesta histórica v2 sin estos indicadores y muestra el objetivo consolidado como no disponible.

`GET /analytics/consolidated/compare` acepta el mismo `targetNetMargin` opcional y lo aplica a ambos períodos. `current.consolidated` y `reference.consolidated` conservan cobertura y métricas previas; `goalComparison` agrega las diferencias de las tres métricas numéricas mediante la regla existente. El semáforo se presenta por período, sin variación entre colores. La web conserva la simulación en `targetMargin` de la URL, con edición y aplicación explícita; actualizar y navegar Atrás/Adelante conservan el margen aplicado. [OpenAPI del consolidado](openapi-analytics-consolidated.yaml).
Si una respuesta histórica v2 carece de `goalComparison`, la web conserva la tabla financiera y presenta la comparación de metas como no disponible.

## MVP Closure — exportación individual XLSX

`GET /eerr/:id/export/xlsx` requiere sesión y UUID v4; admite Admin, Editor y
Lector con acceso a la sucursal. La API usa una sola lectura autorizada del EERR,
excluye soft-deleted y responde 404 si no existe o está fuera de alcance.
El archivo incluye revisión, estado de ciclo de vida y de carga, nota del período,
snapshot histórico activo con ítems/notas/cantidades, y métricas/proyecciones del
calculation-engine v3. `CLOSED` sigue exportable y los campos legacy de lifecycle
se interpretan como `OPEN`. La ruta no escribe ni exige `expectedRevision`.

Respuesta: `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`,
`Content-Disposition: attachment` con `EERR_<SUCURSAL>_AAAA-MM.xlsx` saneado,
`Cache-Control: private, no-store` y `X-Content-Type-Options: nosniff`.
Una conversión monetaria que no preserve centavos responde 422
`EXPORT_PRECISION_LIMIT`; un snapshot persistido inválido, 500
`INVALID_PERSISTED_DATA`. XLSX de resultados usa números y porcentajes Excel,
sin fórmulas. No sustituye la plantilla XLSX de importación, cuyo importe es texto.
`GET /eerr/:id/export/pdf` comparte autorización, snapshot único, semántica
legacy/CLOSED/soft-delete y filename saneado con XLSX. Responde
`application/pdf`, `Content-Disposition: attachment` con extensión `.pdf`,
`Cache-Control: private, no-store` y `X-Content-Type-Options: nosniff`.
Completa el PDF en memoria antes de enviar cabeceras: un error de render responde
500 `PDF_RENDER_FAILED`, sin archivo parcial. El reporte A4 apaisado pagina la
tabla y las notas, repite su encabezado y presenta valores decimales exactos como
texto, incluso si Excel no pudiera conservarlos como celdas numéricas.
La web descarga ambos formatos como Blob con la sesión existente. CORS expone
`Content-Disposition` para conservar el nombre de archivo de la respuesta;
ante un nombre ausente o inválido usa `EERR.pdf` o `EERR.xlsx`. Una respuesta XLSX
con `EXPORT_PRECISION_LIMIT` informa que el PDF puede conservar el valor exacto,
sin iniciarlo automáticamente. Analytics, comparativas y consolidado, post-MVP.
