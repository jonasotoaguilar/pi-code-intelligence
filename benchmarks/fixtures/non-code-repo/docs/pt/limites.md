# Limites do serviço

Este documento descreve os limites que um operador pode ajustar. Os números ficam na configuração,
não neste documento.

## Limites de resposta

O limite de resposta é de 4 MiB para cada rota do gateway.

## Limites da fila

A fila de cada trabalhador é finita. Quando a fila está cheia, a requisição é rejeitada de
imediato em vez de esperar por uma vaga.
