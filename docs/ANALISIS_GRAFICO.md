# GRF-02 — Análisis gráfico

La ruta `/analisis-grafico` es una vista de solo lectura para Admin, Editor y Lector. Usa `GET /branches` para los selectores autorizados y `GET /analytics/charts/series` para todos los gráficos. La API valida permisos, cobertura, calendario y revisiones; la web valida el rango antes de consultar y descarta respuestas obsoletas mediante `AbortController` y una generación de solicitud.

## Filtros

- Perspectiva consolidada o sucursal individual. El consolidado puede incluir todas las sucursales autorizadas o un subconjunto explícito.
- Rangos inclusivos de 3, 6 y 12 meses terminados en el mes de referencia; rango personalizado de hasta 24 meses.
- Mes de referencia inicial: mes actual en `America/Argentina/Buenos_Aires`. No se solicitan meses futuros.
- Los cambios de perspectiva, sucursal, período predefinido y subconjunto consultan sin recargar la página. El rango personalizado se aplica mediante su botón para no consultar en cada edición.

## Presentación

Se eligió **SVG nativo**, sin biblioteca adicional: son tres gráficos de líneas acotados y un conjunto fijo de métricas. Cada gráfico permite ocultar series y consultar un punto mediante mouse, teclado o toque. La tabla mensual debajo conserva todos los valores y motivos exactos, y sirve como alternativa accesible. `Number` se usa exclusivamente para coordenadas visuales finitas; los importes y porcentajes mostrados conservan los strings decimales de la API. No se calculan márgenes, resultados, metas ni porcentajes en React.

Los puntos llenos corresponden a períodos completos; los vacíos señalan datos parciales. Los `null` generan huecos, nunca ceros. El indicador y la tabla muestran motivos no calculables, cobertura y semáforo textual. La comparación con el mes anterior presenta ambos valores recibidos de la API sin fabricar una variación financiera. En consolidado, el objetivo es la simulación transitoria con el margen predeterminado del 20 %, no la suma de metas locales.

El estado anterior permanece identificado mientras carga una nueva selección para evitar saltos verticales; un error deja visible ese estado como anterior y ofrece reintento. La firma `sourceSignature` y el rango se comprueban antes de aceptar la respuesta. Un cambio concurrente que produce 409 se informa sin reintento automático.

## Límites

GRF-03 (categorías), GRF-04 (comparación visual detallada entre sucursales), exportación de gráficos y predicciones no forman parte de esta pantalla. Los SVG usan una escala visual aproximada, mientras la tabla y los tooltips mantienen la precisión contractual. Las pruebas unitarias y de workspace comprueban filtros, estados, SVG y tabla. `apps/web/test/graphic.browser.mjs` comprueba el recorrido y el desborde en Chromium; utiliza el runner Playwright externo existente, sin agregarlo como dependencia del proyecto.
