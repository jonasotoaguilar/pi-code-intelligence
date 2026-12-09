# Guía de sesiones

## Cómo renovar una sesión caducada

Cuando una sesión caduca, el middleware llama a `refreshSession`. Se renueva la sesión y se
devuelve el estado actualizado al cliente.

## Dónde se define refreshSession

La función `refreshSession` se define en `src/session.ts`, junto a la validación de la sesión.
