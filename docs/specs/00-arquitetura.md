# WebRadio — Especificação Técnica v1: Arquitetura

> Autor: Nexus (Planejador) · Data: 2026-09-27 · Versão: **v1.1** (aprovada pelo DJ)
> Base: nota `plano-base-webradio` + os 5 ajustes aprovados pelo DJ + a auditoria do Sentinel (`05-seguranca-auditoria.md`).
>
> **v1.1 (2026-09-27):** .NET 10 (D15). A auditoria do Sentinel foi incorporada (D16–D21). O `05-seguranca-auditoria.md` passa a ser **normativo**: tudo que ele recomenda vale como requisito da tarefa citada, salvo o que a tabela "Decisões sobre a auditoria" no fim deste arquivo diz de outro jeito.

Índice da especificação:

| Arquivo | Conteúdo | Público |
|---|---|---|
| `00-arquitetura.md` | Visão macro, decisões, fluxos, riscos | Todos |
| `01-dominio.md` | Entidades, enums, máquinas de estado, invariantes | Forge, Atlas |
| `02-api-rest.md` | Contratos REST, SignalR, endpoints internos, RBAC | Forge, Prism |
| `03-schema-sqlserver.sql` | DDL de referência do SQL Server | Atlas, Forge |
| `04-epico-1-tarefas.md` | Pacote de tarefas do Épico 1 | Forge, Atlas, Prism |
| `05-seguranca-auditoria.md` | Auditoria do Sentinel (normativa) | Todos |
| `06-epico-2-tarefas.md` | Pacote de tarefas do Épico 2 | Forge, Atlas, Prism |
| `07-epico-3-tarefas.md` | Pacote de tarefas do Épico 3 | Forge, Atlas, Prism |
| `08-epico-4-tarefas.md` | Pacote de tarefas do Épico 4 | Forge, Atlas, Prism, Sentinel |
| `09-epico-5-tarefas.md` | Pacote de tarefas do Épico 5 (fechamento da v1 e deploy) | Forge, Atlas, Prism, Lore, Sentinel, Nexus |

---

## 1. Requisitos (reescritos)

1. Tocar a rádio 24/7 por um stream HTTP (Icecast). O áudio vem do **Liquidsoap**, não da API.
2. Manter uma grade de **Programas** sem sobreposição, gravada em **UTC**. O selo "Ao Vivo" muda sozinho no horário, sem refresh.
3. Ouvintes pedem músicas sem precisar de conta, com **anti-spam de 5 min** por dispositivo e IP. O locutor modera em tempo real e o ouvinte é avisado da decisão.
4. Locutores e admins sobem vinhetas, comerciais e músicas. Só toca o arquivo que passou pela **sanitização** (tipo real, hash, duração, antivírus, recodificação).
5. **Autenticação JWT** com RBAC: `Admin`, `Locutor`, `Ouvinte`.

## 2. Arquitetura macro

```
                     Internet
                        │ 80/443 (só produção, E5-D1)
                 ┌──────▼──────┐   Caddy: TLS (Let's Encrypt) e IP real; sem Caddy em dev
                 │ edge (Caddy)│   (rede `edge`, subnet fixa, só com o web)
                 └──────┬──────┘
                        │ http :8080 (única porta pública em dev: 8080)
                 ┌──────▼──────┐
                 │  web (nginx)│── SPA React estática
                 │  gateway    │── /api/*   ─┐
                 └──┬───────┬──┘── /hubs/*  ─┤
          /stream/* │       │                │
             ┌──────▼──┐    │         ┌──────▼──────┐      ┌─────────┐
             │ icecast │    │         │  api (.NET) │◄────►│  redis  │ throttle + backplane SignalR
             └────▲────┘    │         └──┬───────┬──┘      └─────────┘
      source /radio.mp3     │            │       │
             ┌────┴──────┐  │  /internal │       │ EF Core
             │liquidsoap │──┼───────────►│       ▼
             └────┬──────┘  │     ┌──────────────────┐   ┌──────────────┐
                  │ GET presigned │   sqlserver      │◄──│ worker (.NET)│ grade, outbox, sanitização
                  ▼         │     └──────────────────┘   └──────┬───────┘
             ┌─────────┐◄───┘ POST policy (upload do browser)   │
             │  minio  │◄────────────────────────────────────────┘
             └─────────┘
```

### 2.1 Camadas (.NET 10 LTS, Clean Architecture)

> Alvo `net10.0` (decisão D15, 2026-09-27). O plano base pedia .NET 9, mas o .NET 9 é STS e o suporte termina em nov/2026. O .NET 10 é LTS e é o único SDK instalado na máquina de build.

| Projeto | Depende de | Responsabilidade |
|---|---|---|
| `WebRadio.Domain` | nada | Entidades, enums, invariantes, transições de estado, erros de domínio |
| `WebRadio.Application` | Domain | Commands/Queries (MediatR), validadores (FluentValidation), comportamentos de pipeline, **interfaces** (`IRadioDbContext`, `IObjectStorage`, `IRequestThrottle`, `IClock`, `IListenerIdentity`, `IRealtimeNotifier`) |
| `WebRadio.Infrastructure` | Application | EF Core/SQL Server, MinIO (SDK S3), Redis, JWT, hash de senha, outbox |
| `WebRadio.Api` | Application, Infrastructure | Endpoints REST (Minimal APIs agrupadas por feature), hub SignalR, despachante do outbox, autenticação, limite de requisições |
| `WebRadio.Worker` | Application, Infrastructure | Serviço separado: transições da grade, expiração de pedidos, pipeline de sanitização, limpeza |

A regra de dependência é garantida por **teste de arquitetura** (NetArchTest), não só por convenção.

### 2.2 Decisões de arquitetura (ADRs resumidos)

| # | Decisão | Motivo | Alternativa descartada |
|---|---|---|---|
| D1 | **Liquidsoap** é o motor de áudio; o Icecast só distribui o stream (`/radio.mp3`, MP3 128 kbps) | O Icecast não toca arquivos; o Liquidsoap faz fallback, rotação, vinhetas e entrada ao vivo | API tocar áudio (acopla o stream ao ciclo de vida da API) |
| D2 | O Liquidsoap **puxa** a próxima faixa da API (`GET /internal/playout/proxima`) e **avisa** o início (`POST /internal/playout/eventos`) | A API continua como fonte da verdade da fila; o Liquidsoap não acessa o banco | API empurrar pelo telnet do Liquidsoap (frágil e com estado) |
| D3 | **Worker em processo separado** da API | Escalar a API não duplica tarefas agendadas | `BackgroundService` dentro da API |
| D4 | Idempotência do Worker por **UPDATE condicional + outbox na mesma transação**; `sp_getapplock` de sessão só elege um líder | A correção não depende do lock: mesmo com dois workers, só um recebe as linhas no `OUTPUT` | Só o lock distribuído (quebra se a conexão cair) |
| D5 | **Outbox transacional**: o Worker grava o evento no SQL e a API o entrega via SignalR | O Worker não tem clientes SignalR; o evento não se perde se o processo cair entre o commit e o envio | Worker com hub próprio |
| D6 | **Redis adicionado ao compose** (não estava no plano base) | O anti-spam precisa de uma operação atômica (`SET NX EX 300`); também serve de backplane do SignalR com mais de uma API | Cache em memória (quebra com mais de uma instância); tabela SQL (corrida no check-then-set) |
| D7 | Sem sobreposição na grade: **`sp_getapplock` exclusivo na transação** + consulta de interseção | O SQL Server não tem exclusion constraint; com RCSI ligado, um trigger sozinho deixa passar duas inserções concorrentes | Trigger; SERIALIZABLE (bloqueio de faixa largo demais) |
| D8 | Tudo em **UTC** (`datetime2`, sufixo `Utc`, ISO 8601 com `Z`); o fuso `America/Sao_Paulo` só na exibição | Horário de verão/fuso não corrompem a grade | `datetimeoffset` (não precisamos guardar o offset de origem) |
| D9 | **nginx do `web` é o gateway**: SPA, `/api`, `/hubs` e `/stream` na mesma origem | Sem CORS; o cookie de refresh fica `SameSite=Strict`; um único ponto de TLS | Expor API e Icecast em portas separadas |
| D10 | Upload direto ao MinIO por **presigned POST policy** (com `content-length-range` e `Content-Type`) no bucket `quarentena` | O arquivo não passa pela API e o tamanho é limitado pelo storage; o PUT pré-assinado não limita tamanho | Upload via API em chunks |
| D11 | O banco guarda **chave de objeto**, nunca URL | URLs expiram e mudam de host (interno × público) | Guardar `UrlStorage` |
| D12 | Erros em **ProblemDetails (RFC 9457)**; listas paginadas em `{ itens, total, pagina, tamanho }`; recursos retornados sem envelope | É o padrão do ASP.NET Core e o frontend recebe um contrato uniforme | Envelope `{success,data,error}` em tudo |
| D13 | Frontend: **React + Vite + TypeScript + Tailwind**, player `<audio>` único montado **fora** do `<Outlet>` do router | SPA garante que o player não reinicie ao trocar de aba | SSR/Next (o player reinicia em navegação de servidor) |
| D15 | **.NET 10 (LTS)** em todos os projetos, `global.json` fixando o SDK 10.0.x (`rollForward: latestFeature`) | O .NET 9 (STS) perde suporte em nov/2026; a máquina de build só tem o SDK 10 | Instalar o SDK 9 (entregaria uma plataforma sem suporte daqui a 6 semanas) |
| D16 | **Serviço `sanitizer` isolado** (ffmpeg/ffprobe mínimo, `network_mode: none`, sem segredos, `read_only`, `cap_drop: ALL`). O Worker troca arquivos com ele por um volume `tmpfs` compartilhado (protocolo de job: `jobs/{id}/in.bin` + `job.json` → `out.mp3` + `result.json`). Os magic bytes decidem o demuxer (`-f`) e há `-protocol_whitelist file` | Upload não confiável dentro do ffmpeg é SSRF, leitura de `/proc/self/environ` e RCE em demuxer (S-C01) | ffprobe dentro do Worker |
| D17 | **Porta interna da API `:8081`** para `/api/v1/internal/*` e `/health/*` (filtro de endpoint que exige `HttpContext.Connection.LocalPort == 8081` (a porta real do socket; **nunca** `RequireHost`, que compara o cabeçalho `Host`, controlado pelo cliente), com o listener `:8081` do Kestrel ligado só ao IP da rede `playout` e a `127.0.0.1` (o healthcheck roda dentro do contêiner; S-A06)); o nginx só encaminha `:8080` | O bloqueio por `location` no nginx é contornável com maiúsculas (S-A06, S-B05) | Só o `location` de bloqueio no nginx |
| D18 | **Storage na mesma origem**: `/storage/` no nginx → `minio:9000`, só com os métodos e caminhos permitidos; a porta 9000 nunca é publicada. Apps usam usuários de serviço (`svc-api`, `svc-worker`) com política mínima; o bucket `publico` só tem `GetObject` anônimo | Porta S3 e admin expostas, credencial root nas apps, bucket listável (S-A03, S-A04, S-A05) | Porta 9000 pública com CORS |
| D19 | **Redes segmentadas** `borda`, `app`, `dados`, `playout` e `midia-borda` (S-M15: o `web` alcança o Icecast e o MinIO por ela, e não entra na `playout`); segredos **por serviço**; segredos **sempre** por arquivo (`secrets/<nome>` montado em `/run/secrets`, `AddKeyPerFile`), em dev e em produção; `.env.example` só com configuração não secreta + `gerar-segredos.sh/.ps1` + fail-fast no boot; Redis com senha | Segredo compartilhado e rede plana ampliam qualquer invasão (S-C02, S-A10) | `env_file` único para todos |
| D20 | **`db-init` separado do `migrator`**: só o `db-init` usa a SA | A SA nunca entra numa imagem de aplicação (S-A10) | Migrator com SA |
| D21 | **Login sem bloqueio por conta**: bloqueio de 15 min por (conta, IpHash) em Redis; por conta, só alerta e atraso progressivo (≥ 50 falhas/h); resposta **sempre 401 genérico** (o 423 sai do contrato); hash fictício para e-mail inexistente | Bloquear a conta deixa derrubar o Admin, e o 423 revela quais e-mails existem (S-A12) | 5 falhas → conta bloqueada |
| D22 | **Eventos de domínio**: a entidade acumula `IDomainEvent` (interface marcadora no Domain, sem MediatR) numa lista privada. Um `SaveChangesInterceptor` na Infrastructure despacha os eventos **antes do commit, na mesma transação**, para `IDomainEventHandler<T>` da Application. Efeito em banco (revogar refresh tokens) roda no handler; efeito externo (derrubar conexões do hub, SignalR) vira linha no **outbox** (D5), nunca chamada direta | Atomicidade: revogação e mudança de papel ficam na mesma transação; o efeito externo sobrevive a queda do processo | Publicar via MediatR depois do commit (perde o evento se cair) |
| D23 | **GitHub Actions é o ambiente de integração** (decisão do DJ, 2026-09-27): repositório **público** `arthur044/webradio` (o DJ escolheu público para ter proteção de branch e minutos de Actions sem custo; num repo privado do plano Free os checks não bloqueiam o merge). Consequências: todo o histórico do git é público para sempre, então nenhum segredo, `.env`, `.maestri/` ou dado pessoal pode entrar em commit (gitleaks no **histórico inteiro** antes do primeiro push); a `main` exige os checks obrigatórios (sem aprovação obrigatória: todos os agentes usam a mesma conta do GitHub, que não pode aprovar o próprio PR; a revisão do Sentinel e do Guardian é registrada como comentário no PR); os commits usam o e-mail noreply do GitHub, nunca o e-mail pessoal; workflows de PR de fork só rodam com aprovação manual; secret scanning + push protection ligados; tudo que precisa de contêiner (Testcontainers, compilação do DDL, `db-init`/`migrator`, `compose up` de teste de fumaça, Playwright contra o stack) roda em runner `ubuntu-latest`. **Atualização 2026-09-27:** o Docker local foi corrigido (Engine 29.8, Compose v5.5), e testes de integração, DDL e `compose up` também rodam localmente. A CI continua sendo o **gate** oficial do merge | Único ambiente com Docker disponível hoje, sem custo de infraestrutura | Outra VM, Docker remoto (ficam para depois) |
| D24 | **Storage do Épico 1: MinIO pelas imagens Chainguard, fixadas por digest** (decisão do DJ, 2026-10-12): `cgr.dev/chainguard/minio` e `cgr.dev/chainguard/minio-client` no lugar de `minio/minio` e `minio/mc`. O código da aplicação fala só S3 genérico (`IObjectStorage`); o que é específico de MinIO (`mc`, políticas `svc-api`/`svc-worker`) fica isolado no `minio-init`. A renovação do digest entra na rotina de dependências (B3) | O repositório `minio/minio` foi **arquivado** (último push em 2026-04-24) e as imagens oficiais deixaram de ser distribuídas (pull de `minio/minio` negado no Docker Hub). A imagem Chainguard mantém o mesmo servidor, roda sem root e permite fechar o Épico 1 sem mudar D10/D18. **Risco aceito:** upstream arquivado e dependência de um terceiro continuar empacotando. **Reavaliar no Épico 4** (gestão de mídia), quando o storage passa a carregar o produto | Compilar do fonte arquivado (sem correções futuras). Trocar por outro S3 compatível (Garage, SeaweedFS): fica como opção a cogitar mais adiante, porque muda as políticas e exige revalidar POST policy e URLs pré-assinadas |
| D14 | **EF Core Migrations** são a fonte executável; `03-schema-sqlserver.sql` é o contrato do Atlas, que revisa o script gerado (`dotnet ef migrations script`) | Uma fonte executável só; o DBA mantém o controle do resultado | Duas fontes (DDL manual + migrations) divergindo |

## 3. Fluxos de negócio (versão final)

### Fluxo A — Grade e "Ao Vivo"
1. O Admin cria o Programa (`POST /programas`). Na transação: `sp_getapplock 'grade:programa' Exclusive` → consulta de interseção (`InicioUtc < @Fim AND FimUtc > @Inicio AND Status IN (Agendado, AoVivo)`) → se houver conflito, **409** com o id do programa conflitante; senão, INSERT.
   - Como a duração máxima é 12 h, a consulta ganha o limite `InicioUtc > DATEADD(HOUR, -12, @Inicio)` e vira um *seek* de faixa no índice `IX_Programa_Grade`.
2. O Worker roda a cada 10 s (`PeriodicTimer`), só no líder:
   ```sql
   BEGIN TRAN;
   DECLARE @agora datetime2(3) = SYSUTCDATETIME();  -- (3), não (0): datetime2(0) arredonda e anteciparia o início em até 0,5 s
   UPDATE grade.Programa SET Status = 2, AtualizadoEmUtc = @agora
   OUTPUT inserted.Id, inserted.Titulo, inserted.LocutorId INTO @iniciados
   WHERE Status = 1 AND InicioUtc <= @agora AND FimUtc > @agora;
   UPDATE grade.Programa SET Status = 3, AtualizadoEmUtc = @agora
   OUTPUT inserted.Id INTO @finalizados
   WHERE Status IN (1, 2) AND FimUtc <= @agora;
   INSERT infra.EventoOutbox (Tipo, Payload) SELECT 'ProgramaStatusAlterado', ... FROM @iniciados UNION ALL ... @finalizados;
   COMMIT;
   ```
   Rodar de novo não produz nada: é idempotente por construção.
3. O `OutboxDispatcher` da API lê `UPDATE TOP(50) ... WITH (UPDLOCK, READPAST)` onde `ProcessadoEmUtc IS NULL` e publica `ProgramaStatusAlterado` para todos no hub. A entrega é **pelo menos uma vez**: o cliente ignora `eventoId` repetido.
   - **Envelope do `Payload` (B1):** todo evento do outbox é o JSON `{ "grupos": [...], "dados": { ... } }`. O destino é **explícito**: `"grupos": null` publica para todos os clientes do hub; uma lista preenchida publica só para esses grupos do SignalR; **lista vazia ou campo ausente é erro** (o evento fica com `UltimoErro` e não vira broadcast por engano), então o `null` precisa estar escrito no JSON. No código, a interface separa as duas intenções (`EnfileirarParaTodos` / `EnfileirarParaGrupos`). Quem insere por SQL (o Worker, passo 2) grava o mesmo envelope.
   - **Evento interno `UsuarioSessoesRevogadas`** (`dados: { usuarioId }`): não vai para os clientes; o dispatcher o consome para derrubar as conexões do hub daquele usuário quando o papel muda, a conta é desativada ou a senha é trocada.
4. O frontend troca o selo "Ao Vivo" ao receber o evento. Ao reconectar, chama `GET /programas/ao-vivo` para ressincronizar.

### Fluxo B — Pedido de música
1. O frontend gera `listenerId` (`crypto.randomUUID()`, localStorage) e o envia no header `X-Listener-Id` e na query do hub.
2. `POST /pedidos` → `CreateSongRequestCommand`. Ordem do pipeline MediatR: `Logging → Validation (FluentValidation, só campos) → Throttle (IThrottledRequest) → Handler`.
3. `IListenerIdentity` calcula `DeviceHash = HMAC-SHA256(pepper, listenerId)` e `IpHash = HMAC-SHA256(pepper, IP)`. O IP vem de `ForwardedHeaders` **só com o nginx em `KnownProxies`**; IPv6 é normalizado para /64. O banco nunca guarda IP nem listenerId em claro (LGPD).
4. Regras do throttle (Redis; o `RedisRequestThrottle` prefixa toda chave com `wr:`, então a chave real é `wr:throttle:pedido:...`):
   - dispositivo: `SET throttle:pedido:dev:{hash} 1 NX EX 300` → falhou = 429;
   - IP: `INCR throttle:pedido:ip:{hash}` + `EXPIRE NX 300` → acima de 3 = 429 (tolera NAT/Wi-Fi compartilhado);
   - usuário logado: `SET throttle:pedido:usr:{id} NX EX 300`.
   - O 429 volta como ProblemDetails com `retryAfterSeconds` (TTL restante) e o header `Retry-After`.
   - **Redis fora do ar**: cai para uma consulta no SQL nos últimos 5 min (`EXISTS` por dispositivo e por usuário, `COUNT` ≥ 3 por IP), sob `sp_getapplock` pelo hash do dispositivo, registra um warning e o health fica `Degraded` (detalhe no `07`, E3-F01).
   - **Teto global**: com `Pedidos:TetoPendentes` (padrão 300) pedidos `Pendente`, o próximo recebe 429 (S-M13; `07`, E3-D10).
5. O handler grava `Pendente` (e `ProgramaId` do programa da janela atual, se houver: a regra do harbor, que não depende do `Status` do Worker; `07`, E3-D1) e escreve no outbox `PedidoCriado`, que vai para o grupo SignalR `locutores`.
6. O locutor aprova (`midiaId` opcional, que precisa ser uma mídia `Aprovado` do tipo Musica) ou rejeita. O outbox publica `PedidoModerado` para o grupo `listener:{deviceHash}` e para `locutores`.
7. Pedido aprovado com `midiaId` entra na fila de playout (Fluxo D). Sem mídia, o locutor toca manualmente e marca `Tocado`.
8. O Worker expira pedidos `Pendente` há mais de `Pedidos:ExpiracaoMinutos` (padrão 120) → `Expirado`.

### Fluxo C — Upload e sanitização de mídia
1. `POST /midias/uploads` (Locutor/Admin; 20/h por usuário e no máximo 5 abertos por usuário, S-M06) → cria `ArquivoMidia` em `AguardandoUpload` e devolve a presigned POST policy, com as condições **exatas** do S-M01: `bucket` eq `quarentena`, `key` eq `{yyyy}/{MM}/{id}`, `content-length-range [1, limiteDoTipo]`, `Content-Type` eq e validade de 15 min. A URL é `<origem>/storage/quarentena` (D18).
2. O browser envia o arquivo e depois chama `POST /midias/{id}/concluir`. A API faz o `HEAD` do objeto (existe e o tamanho bate), grava `EtagUpload` → `Pendente`.
3. O Worker pega o arquivo (CTE `SELECT TOP (1) ... WITH (UPDLOCK, READPAST, ROWLOCK) ORDER BY DataUploadUtc` → `EmAnalise`, `EmAnaliseDesdeUtc`, `TentativasSanitizacao + 1`; um lease vencido volta para a fila; na 3ª falha atribuível ao arquivo → `Rejeitado`; falha de infraestrutura devolve a tentativa, `08` E4-D13). Ordem a partir do Épico 4 (`08`, E4-F05):
   1. `stat` do objeto: tamanho acima do limite ou `ETag` ≠ `EtagUpload` → `Rejeitado`. Baixa **uma única vez**, com `GET` condicional (`If-Match: <EtagUpload>`, 412 → `Rejeitado`) e corte em `tamanhoBytes + 1`, direto para o `tmpfs` do job; daqui em diante tudo roda sobre essa cópia (S-M02, S-A01);
   2. `HashOriginalSHA256` do arquivo recebido (auditoria, reenvio);
   3. **magic bytes** decidem o formato (`ID3`/sync → mp3, `OggS` → ogg, `RIFF…WAVE` → wav, `fLaC` → flac). Qualquer outro → `Rejeitado`, **sem** ffmpeg;
   4. **antivírus sobre o original** (S-A02 item 5): malware → `Quarentena`, sem passar pelo ffmpeg; falha ou timeout do scanner → continua `Pendente`. Fora de Development, sem scanner o Worker **não sobe**; o `NoOpMalwareScanner` só vale com `IsDevelopment()` **e** `Seguranca:PermitirScannerNoOp=true`;
   5. o Worker entrega o job ao **`sanitizer`** (D16): `ffprobe -protocol_whitelist file -f <fmt>` → whitelist de codec e exatamente 1 stream de áudio → `ffmpeg … -map 0:a:0 -map_metadata -1 -fflags +bitexact … -t <max+1> -fs <max>` → MP3 CBR 192k 44.1 kHz, com timeout duro e kill (comando exato no S-C01);
   6. `DuracaoSegundos` e `MimeType` vêm do **arquivo de saída** (o cabeçalho de entrada não é confiável, S-A01); limites por tipo aplicados sobre ela;
   7. `HashSHA256` da **saída** → duplicata de uma mídia aprovada = `Rejeitado` ("duplicado de {id}");
   8. grava **só a saída** em `midia/`, apaga o original da quarentena → `Aprovado`. `Rejeitado` apaga o objeto na hora; `Quarentena` guarda por 30 dias, isolada, e avisa o Admin (S-B06).
4. O Worker apaga registros em `AguardandoUpload` com mais de 2 h e seus objetos (a policy vale 15 min; `08` E4-D11).
5. As imagens de divulgação **não** usam POST policy: passam pela API (multipart ≤ 2 MB), que recodifica, tira o EXIF, limita a 4096 px e grava em `publico/` com `Content-Type` definido pelo servidor (S-A05).

### Fluxo D — Playout (contrato definido agora, implementação no Épico 2)
- Script do Liquidsoap: `fallback(track_sensitive=false, [ao_vivo_harbor, fila_api, rotacao, silencio_emergencia])`. A `rotacao` é a playlist local (fallback com a API fora), **só no dev e no CI** desde o E4-D16 do `08`; em produção o fallback termina no silêncio do `mksafe` (sem `sine()`); a partir do Épico 4 os pesos entre música, vinheta e comercial ficam na API, que escolhe a faixa da rotação pela `fila_api` (`08`, E4-D4).
- O Liquidsoap fala **só** com `http://api:8081` (porta interna, D17) pela rede `playout`. Ele valida o prefixo da `url` recebida (`http://minio:9000/midia/`) e aplica os metadados com `metadata.map`, nunca concatenando dentro de `annotate:` (S-A09).
- `fila_api` = `request.dynamic` → `GET /internal/playout/proxima` → o Liquidsoap manda o UUID do boot no cabeçalho `X-Playout-Instancia`; a API faz o `UPDATE` sobre uma CTE `SELECT TOP (1) ... WITH (UPDLOCK, READPAST, ROWLOCK) ORDER BY ModeradoEmUtc` (`SET EnviadoPlayoutEmUtc, EnviadoPlayoutInstancia`) no pedido aprovado mais antigo, das últimas 24 h, com mídia `Aprovado` e `Ativo` e ainda não entregue a esta instância (`08`, E4-D5), e devolve uma URL pré-assinada **interna** (`minio:9000`). Sem pedido na fila, a partir do Épico 4 a API devolve uma faixa da rotação da biblioteca (`08`, E4-D4); com a biblioteca vazia responde 204; com uma faixa só, devolve a mesma faixa de novo (`08`, E4-D4 v1.9). Em produção a rotação local não tem faixa e o `silencio_emergencia` assume (`08`, E4-D16).
- `on_track` → `POST /internal/playout/eventos` → grava `midia.Reproducao`, marca o pedido como `Tocado` e publica `TocandoAgora`.
- Ao vivo: o locutor conecta um source client (BUTT, Mixxx) no harbor `:8005/live`, que tem prioridade no fallback.
- Os endpoints `/internal/*` exigem `Authorization: Bearer {Playout__Token}`, e o nginx **bloqueia** `/api/internal` do lado público.

## 4. Segurança (base; o agente DevSecOps aprofunda)

> A fonte detalhada é `05-seguranca-auditoria.md` (normativo). Aqui fica só o resumo.

- Senhas com `PasswordHasher<Usuario>` (PBKDF2-HMAC-SHA512 com **210.000 iterações** (piso OWASP para SHA-512), contagem gravada no próprio hash e **rehash transparente** no login bem-sucedido quando estiver abaixo do alvo; ASP.NET Core Identity), de 12 a 128 caracteres. Bloqueio por (conta, IP) conforme o D21; troca de senha obrigatória no primeiro login do Admin semeado (`DeveTrocarSenha`).
- Access token JWT HS256 de 15 min, chave ≥ 32 bytes decodificados, com `kid` e aceitação da chave anterior durante a rotação. Carrega a claim `sv` (versão de segurança do usuário), conferida em `OnTokenValidated` com `IMemoryCache` de 15 s em todos os endpoints autenticados; AlterarRole, Desativar e trocar-senha incrementam `sv`, então o access token deixa de valer em até 15 s (e não em até 15 min; Sentinel M5). A chave do sucessor do refresh deriva do pepper por HKDF com `info='refresh-successor'`. Refresh token de 7 dias, **rotativo com UPDATE atômico** e janela de tolerância de 10 s (S-M10); reutilizar um token revogado revoga a família. Desativar, rebaixar ou trocar a senha revoga todas as famílias e derruba as conexões do hub (S-M08, S-M11).
- `AllowedHosts` lista só **nomes de host, sem porta** (ex.: `localhost;api`): o HostFiltering do ASP.NET ignora a porta e uma entrada com porta nunca casa (400 em tudo). O `X-Forwarded-Host` do nginx traz a porta; a API a descarta ao comparar. O boot de produção recusa entrada com porta. O compose (F16) deve definir `AllowedHosts` assim.
- `sv` exige coluna nova `seg.Usuario.VersaoSeguranca INT NOT NULL DEFAULT 0` (migration + revisão do Atlas), entregue junto com os `/usuarios`. O CI de backend precisa de SQL Server (`WEBRADIO_TEST_SQL`); sem ele os testes `SqlFact` ficam skipped e não valem como gate (F17).
- Refresh só no cookie `__Secure-wr_refresh` (`HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth`), conferindo também `Origin`/`Sec-Fetch-Site`. O access token fica **só em memória** no frontend.
- `FallbackPolicy` = usuário autenticado: um endpoint anônimo precisa de `AllowAnonymous` explícito.
- Borda HTTPS (E5-D1/D2, 2026-11-23): o Caddy (`edge`) termina o TLS e é o único contêiner publicado (80/443, só IPv4); o nginx segue sendo o gateway (D9). O Caddy não confia em `X-Forwarded-For` de fora e manda o IP do socket; o nginx usa `set_real_ip_from ${EDGE_SUBNET}` (a rede `edge`, só Caddy e web) com `real_ip_recursive off`, então os limites por IP continuam por cliente. O nginx manda à API `X-Forwarded-Proto https` fixo na base de produção (sem isso, todo refresh e logout dá 403 na checagem de origem). HSTS só pelo Caddy. Detalhes e operação: `docs/runbooks/borda-https.md`.
- Borda nginx: `limit_req`/`limit_conn`, timeouts contra slowloris, CSP e headers de segurança em **todo** `location` (S-M13, S-M14), `X-Forwarded-For` sobrescrito, e `KnownNetworks` com a subnet fixa da rede `app` (S-A11). `/stream/` só aceita GET em `radio.mp3` (S-A07).
- Harbor `:8005`: senha ≥ 24 caracteres, publicado só com lista de IPs permitidos ou VPN; em dev, `127.0.0.1`. Autenticação por locutor no Épico 2 (S-A08).
- Limite de requisições (ASP.NET RateLimiter): global de **600/min por IP** (configurável por `RateLimit__LimiteGlobalPorMinuto`, 1 a 100000; acima de 600 só em Development, fora dele a Api recusa subir; o `docker-compose.dev.yml` usa 2000 para o smoke/E2E, `RATE_LIMIT_GLOBAL`); `/auth/login` com **30/min por IP**. **Por que não 100 e 5 (NAT, 2026-11-22):** ouvintes de uma escola, empresa ou CGNAT de operadora dividem um IP; com os limites antigos a audiência inteira de uma rede tomava 429 (e, no login, 401 genérico). O abuso fino continua fora do IP: bloqueio por conta (D21), semáforo de PBKDF2 (503) e throttle de pedidos. No nginx, pelo mesmo motivo: `limit_conn` por IP de **25 em `/stream/`** (era 5; o Icecast aceita 200 ao todo, então 8 IPs o enchem; a capacidade do Icecast se mede no deploy) e de 50 em `/hubs/` (era 10) e `limit_req` de `/api/v1/auth/` de 10 r/s com burst 30 (era 5 r/s, burst 10) e `worker_connections` de 4096 (era 1024: cada ouvinte e cada hub ocupam 2 conexões); `/pedidos` tem o throttle de domínio além disso.
- Contêineres sem root, segredos em `.env` (nunca versionado; o repositório tem `.env.example`), e SQL, MinIO e Redis sem porta pública fora do perfil dev.

## 5. Riscos

| Nível | Risco | Mitigação |
|---|---|---|
| ALTO | URL pré-assinada assinada para o host errado (`minio:9000` × `<origem>/storage`) quebra upload ou playout | Dois clientes S3: interno (Liquidsoap/Worker) e público (`Storage__PublicEndpoint=<origem>/storage`, D18). Teste de integração cobre os dois pelo proxy real |
| ALTO | Troca de programa no Worker com relógio divergente | Só o relógio do SQL (`SYSUTCDATETIME()`) vale como `@agora` na transação; o `IClock` da aplicação não entra na transição |
| MÉDIO | O Liquidsoap fica sem faixa se a API cair | `rotacao` lê uma playlist local montada em volume (só dev/CI desde o E4-D16); `silencio_emergencia` é o último recurso e, em produção, o que toca com a API fora. O stream nunca cai |
| MÉDIO | Índice filtrado ignorado com predicado parametrizado | Os predicados de status nas consultas da fila usam **constante** no LINQ (o EF inlina), e o Atlas confere o plano de execução |
| MÉDIO | NAT faz ouvintes legítimos do mesmo IP levarem 429 | O limite por IP é 3/5 min (o de dispositivo é 1). Monitorar a taxa de 429 |
| BAIXO | Crescimento de `midia.Reproducao` | Índice por data; particionamento mensal só se passar de ~10 milhões de linhas |

## 6. Fora do escopo da v1
Grade recorrente (modelo de repetição semanal que gera as instâncias), busca full-text, transcodificação multi-bitrate (HLS), app mobile, métricas de audiência do Icecast.

## 7. Decisões sobre a auditoria do Sentinel (itens da §7 do `05`)

| Item | Decisão | Onde entra |
|---|---|---|
| Serviço `sanitizer` isolado | **Aceito** (D16). Épico 1: o serviço entra no compose com `profiles: [sanitizacao]` e a interface `IAudioSanitizer` na Application; a imagem com o ffmpeg mínimo vem no Épico 4 | E1-F09, E1-F16 |
| Porta interna `:8081` | **Aceito** (D17), com `/health/*` também nela | E1-F06, F08, F12, F15, F16 |
| Storage em `/storage/` | **Aceito** (D18) | E1-F09, F16, P06 |
| `POST /divulgacoes/imagens` multipart | **Aceito** | `02-api-rest.md §7`, Épico 3 |
| `POST /internal/harbor/auth` | **Aceito para o Épico 2** (rota reservada na `:8081`) | `02-api-rest.md §9` |
| Colunas novas em `ArquivoMidia` | **Aceito**: `HashOriginalSHA256`, `EtagUpload`, `TentativasSanitizacao`, `EmAnaliseDesdeUtc` | `01`, `03` (Atlas aplica na A01) |
| Conta bloqueada | **Sempre 401 genérico**. Recusei a variante "423 depois de senha correta", porque ela confirma ao atacante que a senha está certa. O 423 sai do contrato (D21) | `01 §3`, `02 §2`, E1-F07 |
| `db-init` separado | **Aceito** (D20) | E1-F05, A02, A04, F16 |
| Redes `borda/app/dados/playout/midia-borda` | **Aceito** (D19, S-M15) | E1-F16 |
| `Usuario.DeveTrocarSenha` | **Aceito**: coluna + `POST /auth/trocar-senha`; o login devolve `deveTrocarSenha` | `01`, `02`, `03`, E1-F07, P05 |
| Renomear `docker-compose.override.yml` | **Aceito** (S-M12): vira `docker-compose.dev.yml`, usado explicitamente com `-f` | E1-F16 |
| Cookie `__Secure-wr_refresh` | **Aceito** (S-B01) | `02 §2`, E1-F07, P04 |

Os MÉDIOS e BAIXOS sem impacto de contrato valem como requisito da tarefa citada no `05`.
