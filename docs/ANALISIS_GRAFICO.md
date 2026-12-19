# GRF-02 — Análisis gráfico

La ruta `/analisis-grafico` es una vista de solo lectura para Admin, Editor y Lector. Usa `GET /branches` para los selectores autorizados y `GET /analytics/charts/series` para todos los gráficos. La API valida permisos, cobertura, calendario y revisiones; la web valida el rango antes de consultar y descarta respuestas obsoletas mediante `AbortController` y una generación de solicitud.

## Filtros

- Perspectiva consolidada o sucursal individual. El consolidado puede incluir todas las sucursales autorizadas o un subconjunto explícito.
- Rangos inclusivos de 3, 6 y 12 meses terminados en el mes de referencia; rango personalizado de hasta 24 meses.
- Mes de referencia inicial: mes actual en `America/Argentina/Buenos_Aires`. No se solicitan meses futuros.
- Los cambios de perspectiva, sucursal, período predefinido y subconjunto consultan sin recargar la página. El rango personalizado se aplica mediante su botón para no consultar en cada edición.

## Presentación

El dashboard usa **Recharts 3.11.3** con `react-is` alineado a React 19.2.8. `ResponsiveContainer` vive en una caja con altura explícita para evitar medidas indefinidas; los gráficos se renderizan al medir el cliente, sin diferencias de hidratación. La evolución financiera combina área de ingresos con líneas de costos, gastos y resultado; márgenes usa un eje porcentual; ventas frente a objetivos combina barras reales con referencias. Ejes, grilla, tooltips y leyendas interactivas provienen de Recharts. Cada gráfico permite ocultar series y consultar un punto mediante mouse, teclado o toque. La tabla mensual conserva los valores y motivos exactos como alternativa accesible. `Number` se usa exclusivamente para visualización finita y dentro del rango seguro; los importes y porcentajes mostrados conservan los strings decimales de la API. No se recalculan márgenes, resultados ni metas en React.

Los puntos llenos corresponden a períodos completos; los vacíos y las barras tenues señalan datos parciales. Los `null` generan huecos, nunca ceros, y las líneas no los atraviesan. Las tarjetas KPI priorizan ingresos, resultado neto, margen neto, objetivo y cumplimiento. La comparación con el mes anterior usa `compareMetricValues` del calculation engine: resta exacta en strings decimales, variación porcentual solo con referencia positiva y diferencia en puntos porcentuales para métricas porcentuales. Solo se muestra una comparación definitiva si ambos períodos y ambas métricas están completos. El bloque de cobertura indica EERR completos, parciales, ausentes y meses no definitivos. En consolidado, el objetivo es la simulación transitoria con el margen predeterminado del 20 %, no la suma de metas locales.

El estado anterior permanece identificado mientras carga una nueva selección para evitar saltos verticales; un error deja visible ese estado como anterior y ofrece reintento. La firma `sourceSignature` y el rango se comprueban antes de aceptar la respuesta. Un cambio concurrente que produce 409 se informa sin reintento automático.

## Límites

GRF-03 (categorías), GRF-04 (comparación visual detallada entre sucursales), exportación de gráficos y predicciones no forman parte de esta pantalla. La escala visual es aproximada, mientras las tarjetas, tabla y tooltips mantienen la precisión contractual. Las pruebas unitarias y de workspace comprueban filtros, estados, comparaciones y tabla. `apps/web/test/graphic.browser.mjs` comprueba ejes, interacción, consola y desborde en Chromium a 1440, 768 y 390 px; utiliza el runner Playwright externo existente.
