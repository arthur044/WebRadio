# P19 — Lista de músicas do programa: pacote de tarefas

> Autor: Nexus · 2026-11-30 · Referências: `00-arquitetura.md` (Fluxo D, D7, D17), `01-dominio.md` (§2.3 `Programa`, §2.5 `ArquivoMidia`, §2.7 `Reproducao`), `02-api-rest.md` (§4 programas, §6 mídias, §9 playout), `08-epico-4-tarefas.md` (E4-D4, E4-D5, E4-D14, E4-D16), `09-epico-5-tarefas.md`.
> Donos: **Atlas** (tabela, índices, consulta da `proxima`), **Forge** (domínio, endpoints, `proxima`, `radio.liq`), **Prism** (tela do Admin), **Guardian** (review de todo PR), **Sentinel** (review do PR do Forge: autorização e o `radio.liq`).
> **Origem:** achado P19 do teste na VPS (2026-11-30). Ao agendar um programa não dá para escolher as músicas. **Decisão do dono do produto:** entra na **v1, antes do deploy**; **só o Admin** monta a lista; locutores ficam fora desta entrega.
> **Regra de testes (2026-11-22):** teste automatizado novo só em auth/segurança e dados/SQL. Aqui: a autorização dos endpoints e a consulta da `proxima` (SQL real). A tela é conferida à mão.

## O que entrega

1. O Admin abre um programa da grade e monta a **lista de músicas** dele: busca na biblioteca, adiciona, reordena, remove e salva.
2. Durante a janela do programa (`InicioUtc <= agora < FimUtc`), o playout toca a lista **na ordem**, uma faixa por vez.
3. Ao fim da lista, se o programa ainda não acabou, a lista **recomeça do início** (P10-D4).
4. Fora da janela de qualquer programa com lista, nada muda: pedidos e rotação como no Épico 4.

## Fora desta entrega

- Locutor montar a lista do próprio programa (decisão do dono do produto).
- Grade recorrente (copiar a lista de um programa para outro, "toda segunda"): v2.
- Arrastar e soltar na tela é opcional; o mínimo é subir/descer.
- Horário exato por faixa (comercial às 10h15): fora da v1, como no E4-D4.

## Definição de pronto

1. `GET /programas/{id}/playlist` e `PUT /programas/{id}/playlist` existem, **só Admin** (Locutor e anônimo: 403/401), com o contrato da seção API.
2. A lista aceita só mídia `Aprovado` e `Ativo`, de qualquer tipo; até 500 itens; a mesma mídia pode aparecer mais de uma vez.
3. A lista só pode ser alterada em programa `Agendado` ou `AoVivo` (`Finalizado`/`Cancelado` → 409).
4. Na janela do programa, com pedido aprovado na fila, o pedido toca antes (P10-D3); sem pedido, a `proxima` devolve o **próximo item da lista**, na ordem, e o `FaixaIniciada` marca o item como tocado.
5. Item cuja mídia foi desativada depois de entrar na lista é **pulado** (não trava a lista).
6. Fim da lista dentro da janela: recomeça do primeiro item (P10-D4). Programa sem lista, ou lista só com itens pulados: rotação (E4-D4).
7. Reinício do Liquidsoap no meio do programa não pula nem repete à toa: o item pré-buscado pela instância antiga volta para a instância nova (mesma regra do E4-D5).
8. Ao vivo no harbor continua acima de tudo (o `fallback` do `radio.liq` não muda de ordem).
9. Excluir mídia que está em lista de programa `Agendado`/`AoVivo` só **desativa** (como a mídia com reprodução, E4-D14).
10. Tela do Admin: a partir da grade, "Músicas do programa", com busca, adicionar, subir/descer, remover, duração total da lista × duração do programa, aviso de item desativado, salvar; mensagens em pt-BR; 412 explicado ("a lista mudou, recarregue").
11. CI completo verde; teste de SQL real da `proxima` com lista (ordem, pulo de desativada, volta ao início, item novo e reativado tocando uma vez só, reenvio por instância, pedido antes da lista).

## Decisões

| ID | Decisão | Motivo |
|---|---|---|
| P10-D1 | **Tabela `grade.ProgramaItem`**: `Id uniqueidentifier` PK, `ProgramaId` FK `grade.Programa` (`ON DELETE CASCADE`: programa apagado leva a lista), `MidiaId` FK `midia.ArquivoMidia` (**sem** cascade, ver P10-D7), `Ordem int` (1..500, único por programa), `UltimaVolta int NOT NULL DEFAULT 0`, `EnviadoPlayoutEmUtc datetime2(0) NULL`, `EnviadoPlayoutInstancia uniqueidentifier NULL`, `TocadoEmUtc datetime2(0) NULL`. Índices e consulta: Atlas (parecer no PR dele) | Uma linha por posição permite a mesma música duas vezes e guarda o progresso por item, como o `PedidoMusica` já faz para o reenvio |
| P10-D2 | **Substituição da lista inteira** no `PUT`: o corpo traz a lista ordenada `[{ id?, midiaId }]`. Item com `id` existente **mantém** `UltimaVolta`, `TocadoEmUtc` e o envio (reordenar no meio do programa não faz tocar de novo); item sem `id` é novo; item que sumiu é apagado. Concorrência por **ETag da lista** (hash só dos pares `id`+`midiaId` em ordem; nada do progresso entra, senão cada faixa tocada daria 412 com o programa no ar), `If-Match` obrigatório → 412. **Não** usa o `RowVersion` do `Programa`, para editar a lista não brigar com o Worker trocando o status (o 412 do P4) | Um `PUT` só é simples para a tela e atômico no banco; o ETag próprio isola a lista das transições do programa |
| P10-D3 | **Ordem na `proxima`**: (1) pedido aprovado (E4-D5); (2) item da lista do programa em curso; (3) rotação (E4-D4); (4) 204 = silêncio (E4-D16). "Programa em curso" = a regra de janela do E3-D1 (`InicioUtc <= agora < FimUtc`, `Status` fora de `Finalizado`/`Cancelado`), que não depende do Worker ter rodado | O pedido aprovado é uma decisão explícita de quem modera; a lista é o plano do programa; a rotação é o resto. **Para o dono do produto confirmar** (pergunta 1) |
| P10-D4 | **Fim da lista: recomeça (voltas).** `UltimaVolta` = número da volta em que o item foi entregue pela última vez (0 = nunca). Item tocável = mídia `Aprovado` e `Ativo`. `@voltaAtual = MAX(UltimaVolta)` dos tocáveis do programa. Próximo item = menor `Ordem` entre os tocáveis com `UltimaVolta < @voltaAtual`; a entrega faz `UltimaVolta = @voltaAtual`. **Sem candidato** (todos já entregues nesta volta, ou lista nova com tudo em 0): abre a volta `@voltaAtual + 1` e entrega o menor `Ordem` tocável com `UltimaVolta = @voltaAtual + 1`. Assim item **novo** (0) ou **reativado** (valor antigo) toca **uma** vez na volta corrente e se alinha, nunca em sequência. Captura com `UPDLOCK, READPAST, ROWLOCK` sobre a CTE e serializada por programa (`sp_getapplock` no recurso `playlist:{programaId}` ou equivalente que o Atlas escolher), porque a decisão "abrir volta" lê o conjunto. Lista com um item só: ele se repete (igual ao P2). Sem reset em massa | Coerente com a decisão do P2 ("com poucas músicas, repete até o fim do horário"). A volta corrente derivada do `MAX` dispensa contador no `Programa` (que trocaria o `RowVersion` e daria o 412 do P4). A primeira versão (`MIN(Volta)`) fazia item novo ou reativado tocar várias vezes seguidas (Prism no #194). **Para o dono do produto confirmar** (pergunta 2) |
| P10-D5 | **Reenvio por instância** (E4-D5): antes da regra do P10-D4, a `proxima` procura um item **perdido**: entregue a **outra** instância (`EnviadoPlayoutInstancia IS NOT NULL AND <> @instancia`) e não tocado depois da entrega (`TocadoEmUtc IS NULL OR TocadoEmUtc < EnviadoPlayoutEmUtc`). Achou: reenvia esse item **sem** mexer em `UltimaVolta` (só troca `EnviadoPlayout*`). Item entregue à instância atual e ainda não tocado é a faixa pré-buscada: não volta | A instância só muda quando o Liquidsoap reinicia, único caso em que a faixa pré-buscada se perde. Sem a condição, o reinício pularia uma música da lista |
| P10-D6 | **Contrato do playout**: `ProximaFaixaDto` ganha `programaItemId` (nulo fora da lista). O `radio.liq` guarda `wr_programa_item_id` no `metadata.map` (validado por `uuid_ou_vazio`, como `wr_pedido_id`) e o manda no `FaixaIniciada`. O handler marca `TocadoEmUtc` do item (idempotente) e grava `midia.Reproducao` como hoje (com o `ProgramaId` da janela). Única mudança no `radio.liq`: esse campo | Mesmo caminho do `pedidoId`, já revisado pelo Sentinel (S-A09) |
| P10-D7 | **Mídia na lista**: item **novo** (sem `id`) exige mídia `Aprovado` + `Ativo` (senão 400 no `PUT`); item já salvo continua aceito mesmo com a mídia desativada depois, para o Admin conseguir reordenar ou salvar o resto sem ter de removê-lo. Desativada depois: a `proxima` pula (filtro `EXISTS` como no E4-D5) e a tela mostra o item riscado com aviso. `DELETE /midias/{id}` com item em programa `Agendado`/`AoVivo`: só desativa (estende a regra do E4-D14). Item de programa `Finalizado`/`Cancelado` não bloqueia a exclusão: o handler apaga esses itens antes | Não perder a lista de um programa futuro por uma exclusão; não deixar FK órfã |
| P10-D8 | **Quem edita**: `SomenteAdmin` nos dois endpoints. O `GET` também só Admin nesta entrega (o locutor não vê a lista; pode entrar depois) | Decisão do dono do produto |
| P10-D9 | **Duração**: o `GET` devolve `duracaoTotalSegundos` (soma das mídias ativas). Lista maior ou menor que o programa **não** é erro: maior corta no fim da janela (a faixa em curso termina, `track_sensitive=false` só vale para o ao vivo), menor recomeça (P10-D4) | O Admin decide; a tela só mostra a diferença |
| P10-D10 | **Auditoria**: `PUT` grava log estruturado `PLAYLIST_PROGRAMA_ALTERADA` (programaId, quem, quantidade de itens antes/depois), sem texto livre | Mesmo padrão das outras auditorias (sem tabela de auditoria) |

## API (`02` §4)

| Método | Rota | Contrato |
|---|---|---|
| GET | `/programas/{id}/playlist` | Admin → **200** `{ programaId, itens: [{ id, ordem, midia: { id, titulo, artista, tipoMidia, duracaoSegundos, ativo }, tocadoEmUtc }], duracaoTotalSegundos }` com `ETag`; 404 programa inexistente |
| PUT | `/programas/{id}/playlist` | Admin, `If-Match` obrigatório (ausente → 428). Corpo `{ itens: [{ id?, midiaId }] }` (0 a 500; lista vazia apaga). **200** com o mesmo corpo do `GET` e `ETag` novo; 400 mídia inexistente, item novo com mídia não `Aprovado` ou não `Ativo`, `id` que não é deste programa, `id` repetido; 409 programa `Finalizado`/`Cancelado`; 412 ETag diferente |
| GET | `/internal/playout/proxima` | `ProximaFaixaDto` ganha `programaItemId` (P10-D6) |
| POST | `/internal/playout/eventos` | `FaixaIniciada` aceita `programaItemId` opcional (UUID) |

## Tarefas

| ID | Tarefa | Depende | Critério de aceite |
|---|---|---|---|
| **P19-A01** | **Atlas**: DDL de `grade.ProgramaItem` (P10-D1) na migration e no `03`, índices, a consulta da `proxima` para a lista (P10-D4, P10-D5) com plano medido, e parecer no PR | — | `ddl-check` verde; leituras da consulta registradas no parecer; nada muda nas consultas do E4-D4/E4-D5 |
| **P19-F01** | **Forge**: entidade e regras (P10-D2, D7), `GET`/`PUT` (P10-D8, D10), `proxima` com a lista entre pedido e rotação (P10-D3), `programaItemId` no contrato e no `FaixaIniciada` (P10-D6), `radio.liq` com `wr_programa_item_id`, exclusão de mídia (P10-D7). `teste.sh` do Liquidsoap com um item de lista | A01 | DoD 1 a 9 e 11. Testes novos: autorização dos dois endpoints (Locutor 403, anônimo 401) e SQL real da `proxima` (ordem, pulo, volta, reenvio, pedido antes) |
| **P19-P01** | **Prism**: "Músicas do programa" (inclui os textos da biblioteca usados na busca e as mensagens das chaves de erro do `PUT`) a partir da grade do Admin (P10-D9, DoD 10): busca na biblioteca (`GET /midias` com `status=Aprovado&ativo=true`), adicionar, subir/descer, remover, salvar com `If-Match`, duração total × duração do programa, item desativado com aviso, 412 explicado; data e hora no padrão do P16 | F01 (contrato) | Conferência à mão no navegador (pt-BR e en-US) contra a stack |
| **P19-L01** | **Lore**: README e `deploy.md` (roteiro de conferência: montar uma lista e ouvir na janela do programa) | F01, P01 | Revisão do Guardian |

Ordem de merge: A01 → F01 → P01 → L01 (A01 e F01 podem ir no mesmo PR do Forge, com o parecer do Atlas).

## Perguntas ao dono do produto (antes do F01)

1. **Pedido × lista**: durante um programa com lista, o pedido aprovado de ouvinte toca antes da próxima música da lista (P10-D3, proposta) ou espera o fim da lista?
2. **Fim da lista**: ao terminar a lista antes do fim do programa, recomeça do início (P10-D4, proposta) ou passa para a rotação da biblioteca?
3. **Programa sem locutor**: hoje todo programa exige um locutor. Para um bloco só de músicas ("programa automático"), o Admin escolhe a si mesmo como locutor (funciona hoje, sem mudança) ou o locutor passa a ser opcional (muda o `01` §2.3, a tela e o harbor)?

## Riscos

| Nível | Risco | Tratamento |
|---|---|---|
| MÉDIO | Lista e rotação disputando a "faixa em voo" (E4-D4) | A faixa da lista também vira a "em voo"; a rotação depois do programa já a exclui |
| BAIXO | Editar a lista com o programa no ar muda o que toca na próxima faixa | Esperado; a faixa em curso não é interrompida |
| BAIXO | Programas encostados (fim de um = início do outro): a faixa do anterior termina dentro do seguinte | Aceito; a `proxima` seguinte já pega a lista do novo |
