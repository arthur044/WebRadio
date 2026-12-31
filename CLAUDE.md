# WebRadio — regras para agentes

Plataforma de webradio interativa. Backend .NET (Clean Architecture + CQRS/MediatR, SQL Server), frontend React 19 + Vite + Tailwind 4, streaming Icecast/Liquidsoap, tudo em Docker. Specs em `docs/specs/`, processo em `docs/processo-de-desenvolvimento.md` (leia antes de abrir PR).

## Time (Orca)

Desde 2026-12-31 os agentes rodam no app **Orca**, no PC do dono do produto (a VPS dos agentes foi desligada). O guia local de cada sessão fica em `~/Projects/webradio-orca/LEIA-ME.md`, fora do git.

Fale com o time por `orca orchestration` (nunca por `terminal send`). O handle de cada agente está em `~/Projects/webradio-orca/handles.txt`:

```bash
ORCA=~/.config/orca/linux-orca-cli-shim/orca
$ORCA orchestration send --to <handle> --type question --subject '<tema>' --body '<texto>' --json   # mensagem longa: --body-file
$ORCA orchestration check --json                                                                 # caixa de entrada
# --type: question (pergunta), status (aviso), worker_done (fecha um dispatch, pede --outcome succeeded|failed), dispatch, merge_ready, escalation, handoff, decision_gate, heartbeat
$ORCA orchestration reply --id <msg_id> --body '<resposta>' --json
```

Ao responder, faça da última linha da resposta, sozinha, o resumo `RESULTADO: <ok|bloqueado|pergunta> — <PR/commit ou "nada"> — <próximo passo>`. Quem perguntou lê essa linha, não a resposta inteira. Ao terminar uma tarefa, avise o Nexus; sem trabalho, peça ao Nexus.

Antes de começar uma tarefa, localize-se no **ai-memory** (projeto `arthur044-webradio`): busque o assunto e leia `estado/atual.md`. Descobertas que valem para os próximos agentes vão em `notas/<assunto>.md`; achado de segurança ainda aberto nunca vai para lá (ver `docs/specs/05-seguranca-auditoria.md` §9.6).

| Agente | Papel | Diretório |
|---|---|---|
| Nexus | planejador/arquiteto, fila de merge | `~/orca/workspaces/webradio/nexus` |
| Forge | backend .NET | `~/orca/workspaces/webradio/forge` |
| Prism | frontend React | `~/orca/workspaces/webradio/prism` |
| Atlas | DBA SQL Server | `~/orca/workspaces/webradio/atlas` |
| Turbo | CI mais rápida | `~/orca/workspaces/webradio/turbo` |
| Faxina | limpeza da suíte de testes | `~/orca/workspaces/webradio/faxina` |
| Lore | documentação | `~/Projects/webradio` (dono do checkout principal) |
| Guardian | code review (só leitura) | `~/Projects/webradio` |
| Sentinel | segurança (só leitura) | `~/Projects/webradio` |

**Recursos**: o PC tem 4 núcleos e 15 GB de RAM para todos os agentes. Só um job pesado de Docker por vez (SQL Server, compose, smoke), com a trava `flock ~/Projects/webradio-orca/docker.lock <comando>`; prefira o CI do GitHub para suítes grandes e apague seus contêineres e volumes de teste ao terminar.

## Git

- Cada agente que escreve tem seu worktree; trabalhe só no seu (o Orca pode tê-lo criado numa branch própria, isso é normal). Branch: `<agente>/<tarefa-id>` a partir de `origin/main`.
- No checkout principal (`~/Projects/webradio`), só o Lore troca de branch. Guardian e Sentinel usam apenas `git fetch`, `git show`, `git diff`, `git log`.
- `git add` só dos caminhos que você mudou. Nunca `git add -A`/`git add .`, `git stash`, reset hard ou clean.
- Conventional Commits (`feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`), mensagens em PT-BR.
- `main` protegida. Review do Guardian sempre; Sentinel para auth/storage/infra/segredos; Atlas para SQL/migrations.
- Code review só com PR aberto. Findings via `gh pr review <N> --comment --body-file <arquivo>` (`--approve` falha: mesma conta).

## Comandos

Backend (raiz do worktree):
```bash
dotnet restore backend/WebRadio.slnx
dotnet build backend/WebRadio.slnx --configuration Release   # TreatWarningsAsErrors
dotnet test backend/WebRadio.slnx --filter "Categoria!=Integracao"
```

Frontend (`cd frontend`):
```bash
npm run lint && npm test && npm run build
npm run test:e2e        # Playwright
npm run format:check
```

Docker dev: `docker compose -f docker-compose.dev.yml up` (o arquivo dev precisa de `-f` explícito).

## Antes de dizer "pronto"

Rode build + testes da área que mudou e cite o resultado. CI também roda gitleaks: nunca commite segredo; segredos vão em arquivo, não em `.env`.
