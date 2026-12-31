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
11. CI completo verde; teste de SQL real da `proxima` com lista (ordem, pulo de desativada, volta ao início, item novo e reativado tocando uma vez só, reenvio por instância só do programa em curso e sem reenviar item já tocado, pedido antes da lista, dois `PUT` com o mesmo ETag (o segundo 412)).

## Decisões

| ID | Decisão | Motivo |
|---|---|---|
| P10-D1 | **Tabela `grade.ProgramaItem`**: `Id uniqueidentifier` PK, `ProgramaId` FK `grade.Programa` (`ON DELETE CASCADE`: programa apagado leva a lista), `MidiaId` FK `midia.ArquivoMidia` (**sem** cascade, ver P10-D7), `Ordem int` (1..500, sem lacunas, mantida pelo `PUT` dentro do lock; índice **não único** `(ProgramaId, Ordem)`: o único quebra a reordenação no EF 10.0.15 com *circular dependency*, reproduzido pelo Forge), `UltimaVolta int NOT NULL DEFAULT 0` (volta da última entrega), `TocadaNaVolta int NOT NULL DEFAULT 0` (volta do último `FaixaIniciada`), `EnviadoPlayoutEmUtc datetime2(0) NULL`, `EnviadoPlayoutInstancia uniqueidentifier NULL`, `TocadoEmUtc datetime2(0) NULL` (só para a tela, relógio da API). Índices, consulta e como o `PUT` grava (só `Ordem` dos itens mantidos, insere os novos, apaga os removidos; **nunca** regrava `UltimaVolta`, `TocadaNaVolta`, `TocadoEmUtc` e `EnviadoPlayout*` dos mantidos): Atlas, no parecer | Uma linha por posição permite a mesma música duas vezes e guarda o progresso por item, como o `PedidoMusica` já faz para o reenvio |
| P10-D2 | **Substituição da lista inteira** no `PUT`: o corpo traz a lista ordenada `[{ id?, midiaId }]`. Item com `id` existente **mantém** `UltimaVolta`, `TocadaNaVolta`, `TocadoEmUtc` e o envio (reordenar no meio do programa não faz tocar de novo); o `midiaId` de um item existente é **imutável** (diferente → 400); item sem `id` é novo; item que sumiu é apagado. **Concorrência**: ETag da lista = hash só dos pares `id`+`midiaId` em ordem (nada do progresso, senão cada volta daria 412). O `PUT` abre transação, pega `sp_getapplock` exclusivo no recurso `playlist:{programaId}` (o mesmo da captura do P10-D4), relê a lista, confere o `If-Match` e grava, tudo dentro do lock: dois `PUT` com o mesmo ETag → o segundo toma 412 (sem *lost update*). Não toca no `RowVersion` do `Programa` (o 412 do P4) | Um `PUT` só é simples para a tela e atômico no banco; o ETag calculado sozinho não protege contra dois `PUT` simultâneos (Guardian no #194) |
| P10-D3 | **Ordem na `proxima`**: (1) pedido aprovado (E4-D5); (2) item da lista do programa em curso; (3) rotação (E4-D4); (4) 204 = silêncio (E4-D16). "Programa em curso" = a regra de janela do E3-D1 (`InicioUtc <= agora < FimUtc`, `Status` fora de `Finalizado`/`Cancelado`), que não depende do Worker ter rodado | O pedido aprovado é uma decisão explícita de quem modera; a lista é o plano do programa; a rotação é o resto. **Para o dono do produto confirmar** (pergunta 1) |
| P10-D4 | **Fim da lista: recomeça (voltas).** `UltimaVolta` = número da volta em que o item foi entregue pela última vez (0 = nunca). Item tocável = mídia `Aprovado` e `Ativo`. `@voltaAtual = MAX(UltimaVolta)` dos tocáveis do programa. Próximo item = menor `Ordem` entre os tocáveis com `UltimaVolta < @voltaAtual`; a entrega faz `UltimaVolta = @voltaAtual`. **Sem candidato** (todos já entregues nesta volta, ou lista nova com tudo em 0): abre a volta seguinte, entregando o menor `Ordem` tocável e gravando nele `UltimaVolta = @voltaAtual + 1` (o `MAX` sobe e os outros passam a ser elegíveis). Assim item **novo** (0) ou **reativado** (valor antigo) toca **uma** vez na volta corrente e se alinha, nunca em sequência. Captura serializada por programa com `sp_getapplock` exclusivo no recurso `playlist:{programaId}` (o **mesmo** do `PUT`, P10-D2), com espera curta (ex.: 1 s, bem abaixo dos 5 s de timeout da `proxima` no `radio.liq`; passou → segue para a rotação nesta chamada), e **sem `READPAST`**: com a lista travada por um `PUT`, pular linhas faria entregar o item errado ou abrir volta antes da hora (Forge no #194). Dentro do lock, `UPDLOCK, ROWLOCK` bastam. Lista com um item só: ele se repete (igual ao P2). Sem reset em massa | Coerente com a decisão do P2 ("com poucas músicas, repete até o fim do horário"). A volta corrente derivada do `MAX` dispensa contador no `Programa` (que trocaria o `RowVersion` e daria o 412 do P4). A primeira versão (`MIN(Volta)`) fazia item novo ou reativado tocar várias vezes seguidas (Prism no #194). **Para o dono do produto confirmar** (pergunta 2) |
| P10-D5 | **Reenvio por instância** (E4-D5), só no **programa em curso**: antes da regra do P10-D4, a `proxima` procura um item **perdido** = tocável (`Aprovado` e `Ativo`), entregue a **outra** instância (`EnviadoPlayoutInstancia IS NOT NULL AND <> @instancia`) e não tocado depois da entrega (`TocadaNaVolta < UltimaVolta`). Achou: reenvia **sem** mexer em `UltimaVolta` (só troca `EnviadoPlayout*`). Item entregue à instância atual e não tocado é a faixa pré-buscada: não volta. Contadores em vez de datas: não dependem do relógio do Liquidsoap nem da precisão de segundo. **Caso aceito**: lista de **1 item**, o `FaixaIniciada` da volta N pode chegar depois da entrega da volta N+1 e marcar a N+1 como tocada; num reinício nesse instante, perde-se uma repetição da mesma música (a lista continua) | A instância só muda quando o Liquidsoap reinicia, único caso em que a faixa pré-buscada se perde (Guardian no #194: a comparação de datas era frágil) |
| P10-D6 | **Contrato do playout** (`02` §9): `ProximaFaixaDto` ganha `programaItemId` (nulo fora da lista). No `radio.liq`, `wr_programa_item_id` entra **sempre** na lista `meta`, mesmo vazio, por `uuid_ou_vazio` (nunca condicional, para um valor de mesmo nome vindo do arquivo não ser aproveitado pelo `metadata.map(update=true)`); `programaItemId` é opcional no `json.parse` e o evento só o manda quando não vazio; o `ao_vivo` mantém `metadata.map(update=false, ...)` (o source client não forja `wr_*`). No `FaixaIniciada`: `programaItemId` = `Guid.Empty` → 400; item existente **e** `item.MidiaId == midiaId` → `TocadaNaVolta = UltimaVolta` e `TocadoEmUtc = agora da API` (sempre sobrescreve); item inexistente (apagado por um `PUT` depois da pré-busca), sem `midiaId` ou par trocado → ignora o item, grava a `Reproducao` normalmente, **202**. Única mudança no `radio.liq`: esse campo | Mesmo caminho e mesmas defesas do `pedidoId` (S-A09, #143), pedidos do Sentinel no #194 |
| P10-D7 | **Mídia na lista**: item **novo** exige mídia `Aprovado` + `Ativo` (senão 400); item já salvo continua aceito com a mídia desativada depois (o Admin reordena ou salva o resto sem removê-lo); a `proxima` só entrega tocável (P10-D4, D5) e passa pelo `MontarAsync`, que filtra de novo. **`DELETE /midias/{id}`** (estende o E4-D14): com item em programa `Agendado`/`AoVivo` → só desativa; senão, no caminho de exclusão física, depois da checagem de reprodução, apaga os itens de programas `Finalizado`/`Cancelado` no **mesmo** `SaveChanges` da mídia (se a remoção falhar, os itens ficam). **Corrida** `DELETE` × `PUT` inserindo item da mesma mídia: violação de FK (547) no `PUT` → **400** "a mídia não está mais disponível"; no `DELETE` → **409** `/erros/midia-em-uso` (mesmo padrão do `/erros/imagem-em-uso`) | Não perder a lista de um programa futuro por uma exclusão; nenhum 500 por FK |
| P10-D8 | **Quem edita**: `SomenteAdmin` nos dois endpoints, cada rota com o **próprio** `RequireAuthorization("SomenteAdmin")` (o grupo `/programas` mistura rotas anônimas e restritas), sem `PermitirComTrocaDeSenhaPendente`. O `GET` também só Admin nesta entrega. O `ProgramaDto` (rotas anônimas `/programas`, `/programas/{id}`, `/programas/ao-vivo`) e os eventos do hub **não** passam a carregar a lista nem dados dos itens. `PUT`: `itens` nulo, elemento nulo ou mais de 500 → 400 **antes** de ir ao banco; as mídias são validadas numa consulta só | Decisão do dono do produto; defesas do Sentinel no #194 |
| P10-D9 | **Duração**: o `GET` devolve `duracaoTotalSegundos` (soma das mídias ativas). Lista maior ou menor que o programa **não** é erro: maior corta no fim da janela (a faixa em curso termina, `track_sensitive=false` só vale para o ao vivo), menor recomeça (P10-D4) | O Admin decide; a tela só mostra a diferença |
| P10-D10 | **Auditoria**: `PUT` grava log estruturado `PLAYLIST_PROGRAMA_ALTERADA` (programaId, quem, quantidade de itens antes/depois), sem texto livre | Mesmo padrão das outras auditorias (sem tabela de auditoria) |

## API (`02` §4 e §9)

| Método | Rota | Contrato |
|---|---|---|
| GET | `/programas/{id}/playlist` | Admin → **200** `{ programaId, itens: [{ id, ordem, midia: { id, titulo, artista, nomeOriginal, tipoMidia, duracaoSegundos, ativo }, tocadoEmUtc }], duracaoTotalSegundos }` com `ETag`; 404 programa inexistente |
| PUT | `/programas/{id}/playlist` | Admin, `If-Match` obrigatório (ausente → 428). Corpo `{ itens: [{ id?, midiaId }] }` (0 a 500; lista vazia apaga). **200** com o mesmo corpo do `GET` e `ETag` novo; Erros no formato do resto da API: **400** `/erros/validacao` com chaves `itens` (nulo, elemento nulo, > 500), `itens[i].id` (`id` de outro programa, repetido, `midiaId` diferente do salvo) e `itens[i].midiaId` (mídia inexistente, item novo com mídia não `Aprovado`/`Ativo`, mídia apagada no meio por FK); **409** `/erros/transicao-invalida` (programa `Finalizado`/`Cancelado`); **412** `/erros/versao-desatualizada`; **428** como o resto da API. Resumo: 400 corpo inválido, mídia inexistente, item novo com mídia não `Aprovado` ou não `Ativo`, `id` que não é deste programa, `id` repetido, `id` existente com `midiaId` diferente, mídia apagada no meio (FK); 409 programa `Finalizado`/`Cancelado`; 412 ETag diferente |
| GET | `/internal/playout/proxima` | `ProximaFaixaDto` ganha `programaItemId` (P10-D6) |
| POST | `/internal/playout/eventos` | `FaixaIniciada` aceita `programaItemId` opcional (UUID; `Guid.Empty` → 400; item inexistente ou par trocado → ignorado, 202) (P10-D6) |
| DELETE | `/midias/{id}` | estendido pelo P10-D7 (só desativa com item em programa `Agendado`/`AoVivo`; 409 na corrida com o `PUT`) |

## Tarefas

| ID | Tarefa | Depende | Critério de aceite |
|---|---|---|---|
| **P19-A01** | **Atlas**: DDL de `grade.ProgramaItem` (P10-D1) na migration e no `03`, índices, a consulta da `proxima` para a lista (P10-D4, P10-D5) com plano medido, e parecer no PR | — | `ddl-check` verde; leituras da consulta registradas no parecer; nada muda nas consultas do E4-D4/E4-D5 |
| **P19-F01** | **Forge**: entidade e regras (P10-D2, D7), `GET`/`PUT` (P10-D8, D10), `proxima` com a lista entre pedido e rotação (P10-D3), `programaItemId` no contrato e no `FaixaIniciada` (P10-D6), `radio.liq` com `wr_programa_item_id`, exclusão de mídia (P10-D7). `teste.sh` do Liquidsoap com um item de lista | A01 | DoD 1 a 9 e 11. Testes novos: autorização dos dois endpoints (Locutor 403, anônimo 401) e SQL real da `proxima` (ordem, pulo, volta, reenvio, pedido antes) |
| **P19-P01** | **Prism**: "Músicas do programa" (inclui o texto da biblioteca para a exclusão que **só desativa** porque a mídia está em lista de programa, P10-D7, e as mensagens das chaves de erro do `PUT`) a partir da grade do Admin (P10-D9, DoD 10): busca na biblioteca (`GET /midias` com `status=Aprovado&ativo=true`), adicionar, subir/descer, remover, salvar com `If-Match`, duração total × duração do programa, item desativado com aviso, 412 explicado; data e hora no padrão do P16 | F01 (contrato) | Conferência à mão no navegador (pt-BR e en-US) contra a stack |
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
| MÉDIO | **A lista não começa no horário exato**: o `request.dynamic` pré-busca a próxima faixa quando a atual começa, e a faixa em curso não é cortada. A primeira música da lista entra depois que a faixa tocando no início do programa acaba (até a duração dela, hoje até 30 min; com a pré-busca, até duas faixas). O mesmo no fim: o programa seguinte começa quando a faixa da lista acaba | Aceito na v1, **avisar o dono do produto**. Cortar a faixa no horário exato exige mudar o `radio.liq` (fonte por programa com `track_sensitive=false` ou `skip` pela API): v2, se ele pedir |
