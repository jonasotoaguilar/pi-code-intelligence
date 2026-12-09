# Límites del servicio

Este documento describe los límites que un operador puede ajustar. Los números viven en la
configuración, no en este documento.

## Límites de respuesta

El límite de respuesta es de 4 MiB para cada ruta del gateway.

## Límites de la cola

La cola de cada trabajador es finita. Cuando la cola está llena, la petición se rechaza de
inmediato en lugar de esperar un turno.
