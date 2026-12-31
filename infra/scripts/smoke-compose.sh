#!/usr/bin/env bash
# =============================================================================
# WebRadio — infra/scripts/smoke-compose.sh (E1-F16/F17, Definição de Pronto 1–4 e 8)
#
# Roda contra o stack JÁ no ar (docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --wait).
# Usado pelo job compose-smoke do CI e localmente. Confere TODOS os itens e acumula as falhas: imprime cada uma e sai com
# 1 no fim se houve alguma (0 se tudo ok). Nunca imprime segredo.
#
# O stack no ar é o do DEV (docker-compose.dev.yml); por isso as seções "base de produção" conferem a topologia do
# docker-compose.yml SOZINHO pelo `docker compose config --format json` (redes, portas, capabilities), sem subir nada.
#
# SMOKE_PRODUCAO=1 (E5-F05, job `compose-producao`): o stack no ar é a base de PRODUÇÃO (docker-compose.yml + o override do CI), atrás do Caddy em `tls internal`,
# e o smoke fala com ele por https://$DOMINIO. Precisa de DOMINIO e ACME_EMAIL no ambiente, do domínio no /etc/hosts e de CURL_CA_BUNDLE apontando para a CA do Caddy.
# O que é do dev (seed, Development, portas de diagnóstico) não se confere; o que é só da produção (80/443, HSTS, sem IPv6, Production) passa a valer.
#
# O ao vivo (DoD 1, 3, 4 e 7 do Épico 2) é conferido por infra/scripts/smoke-ao-vivo.sh, que roda DEPOIS deste (o primeiro login do
# Admin semeado, com a troca de senha pendente, só existe antes dele) e antes do E2E; a porta do harbor só existir no live.yml e a
# base de produção publicar só a 8080 ficam aqui, na seção "base de PRODUÇÃO".
#
#   infra/scripts/smoke-compose.sh
# =============================================================================
set -euo pipefail
export LC_ALL=C

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$RAIZ"
PRODUCAO="${SMOKE_PRODUCAO:-}"
if [[ -n "$PRODUCAO" ]]; then
  : "${DOMINIO:?SMOKE_PRODUCAO=1 precisa do DOMINIO no ambiente (o do job: webradio.test)}"
  COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.smoke.yml -f docker-compose.ci-prod.yml)
  BASE="${SMOKE_BASE:-https://$DOMINIO}"
else
  COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.dev.yml)
  BASE="${SMOKE_BASE:-http://localhost:8080}"
fi
ORIGEM="${SMOKE_ORIGEM:-$BASE}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

falhas=0
ok()    { printf '  ok    %s\n' "$1"; }
falha() { printf '  FALHA %s\n' "$1"; falhas=$((falhas + 1)); }
esperar() { # $1 descrição, $2 esperado, $3 obtido
  if [[ "$2" == "$3" ]]; then ok "$1 ($3)"; else falha "$1: esperado $2, veio $3"; fi
}
status() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@"; }
# Cabeçalhos de segurança do nginx (S-M14) numa rota: CSP (default-src, script-src e frame-ancestors) e nosniff. O add_header não é
# herdado entre locations, então cada location precisa do seu include de security-headers.conf; a API não emite nenhum destes
# cabeçalhos, logo o que aparece aqui vem do nginx, qualquer que seja o status do upstream.
confere_cabecalhos() { # $1 caminho
  local cab
  cab="$(curl -s -I --max-time 10 "$BASE$1" | tr -d '\r')"
  if grep -qi "^content-security-policy: .*default-src 'self'" <<<"$cab" \
     && grep -qi "^content-security-policy: .*script-src 'self'" <<<"$cab" \
     && grep -qi "^content-security-policy: .*frame-ancestors 'none'" <<<"$cab"; then ok "CSP em $1"; else falha "CSP ausente ou diferente em $1"; fi
  grep -qi '^x-content-type-options: nosniff' <<<"$cab" && ok "nosniff em $1" || falha "X-Content-Type-Options ausente em $1"
}

echo "== 1. todos os serviços healthy e os one-shots com exit 0"
while read -r servico estado; do
  case "$estado" in
    *healthy*|*"Exited (0)"*) ok "$servico" ;;
    *) falha "$servico: $estado" ;;
  esac
done < <("${COMPOSE[@]}" ps -a --format '{{.Service}} {{.Status}}')

echo "== 2. SPA e stream"
esperar "GET / (SPA)" 200 "$(status "$BASE/")"
# A base do web é trocada de tempos em tempos e nada mais afirma que os cabeçalhos continuam saindo: uma rota de cada location.
for rota in / /api/v1/auth/me /api/v1/stream/qualquer /hubs/x /stream/radio.mp3 /storage/midia/x; do confere_cabecalhos "$rota"; done
# O allowlist de /storage/: objeto de mídia sem assinatura e listagem de bucket nunca respondem (S-A05).
esperar "/storage/midia/x sem assinatura" 404 "$(status "$BASE/storage/midia/x")"
esperar "/storage/midia/ (listagem do bucket)" 404 "$(status "$BASE/storage/midia/")"
cabecalhos="$(curl -s -I --max-time 10 "$BASE/stream/radio.mp3" | tr -d '\r')"
esperar "HEAD /stream/radio.mp3" 200 "$(head -1 <<<"$cabecalhos" | cut -d' ' -f2)" # HTTP/1.1 no dev, HTTP/2 atrás do Caddy
grep -qi '^content-type: audio/mpeg' <<<"$cabecalhos" && ok "content-type audio/mpeg" || falha "content-type do stream"
curl -s --max-time 4 "$BASE/stream/radio.mp3" -o "$TMP/amostra.mp3" || true
[[ "$(stat -c %s "$TMP/amostra.mp3")" -gt 16000 ]] && ok "stream entrega áudio" || falha "stream sem dados"
esperar "S-A07 /stream/admin/" 404 "$(status "$BASE/stream/admin/")"
esperar "S-A07 PUT /stream/radio.mp3" 403 "$(status -X PUT "$BASE/stream/radio.mp3")"

echo "== 3. login do Admin semeado, troca de senha obrigatória, /auth/me"
corpo="$(python3 -c 'import json,sys; print(json.dumps({"email": open(sys.argv[1]).read(), "senha": open(sys.argv[2]).read()}))' secrets/seed_admin_email secrets/seed_admin_senha)"
# O corpo (com a senha do Admin) vai por stdin: no argv ele apareceria no `ps` numa máquina compartilhada.
resp="$(curl -s --max-time 10 -c "$TMP/cookies" -H 'Content-Type: application/json' --data-binary @- "$BASE/api/v1/auth/login" <<<"$corpo")"
token="$(python3 -c 'import json,sys; print(json.loads(sys.stdin.read()).get("accessToken",""))' <<<"$resp" 2>/dev/null || true)"
if [[ -n "$token" ]]; then
  [[ "${GITHUB_ACTIONS:-}" == "true" ]] && echo "::add-mask::$token"
  ok "login do Admin"
  deve="$(python3 -c 'import json,sys; print(json.loads(sys.stdin.read())["deveTrocarSenha"])' <<<"$resp")"
  esperar "deveTrocarSenha no primeiro login" True "$deve"
  esperar "/auth/me com token" 200 "$(status -H "Authorization: Bearer $token" "$BASE/api/v1/auth/me")"
  esperar "rota qualquer com token restrito" 403 "$(status -H "Authorization: Bearer $token" "$BASE/api/v1/stream/qualquer")"
  esperar "refresh sem Origin" 403 "$(status -b "$TMP/cookies" -X POST "$BASE/api/v1/auth/refresh")"
  esperar "refresh com Origin de outra origem" 403 "$(status -b "$TMP/cookies" -H 'Origin: https://evil.example' -X POST "$BASE/api/v1/auth/refresh")"
  # O nginx reescreve o X-Forwarded-Host/Proto (default.conf.template): um cliente que os forja não vira "a própria origem" (#19).
  esperar "refresh com X-Forwarded-Host forjado" 403 "$(status -b "$TMP/cookies" -H 'Origin: https://evil.example' -H 'X-Forwarded-Host: evil.example' -H 'X-Forwarded-Proto: https' -X POST "$BASE/api/v1/auth/refresh")"
  esperar "refresh da mesma origem" 200 "$(status -b "$TMP/cookies" -H "Origin: $ORIGEM" -X POST "$BASE/api/v1/auth/refresh")"
else
  falha "login do Admin (sem accessToken; o Admin já trocou a senha? use volumes limpos)"
fi
esperar "/auth/me sem token" 401 "$(status "$BASE/api/v1/auth/me")"

if [[ "${SMOKE_SEED_DEV:-}" == "1" ]]; then
  echo "== A03. seed de dev (SEED_DEV_DATA=true): a semana de grade criada pelo DevDataSeeder aparece na API pública"
  de="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  ate="$(date -u -d '+10 days' +%Y-%m-%dT%H:%M:%SZ)"
  grade="$(curl -s --max-time 10 "$BASE/api/v1/programas?deUtc=$de&ateUtc=$ate")"
  sementes="$(python3 -I -c 'import json,sys; print(sum(1 for p in json.loads(sys.stdin.read()) if p["titulo"].startswith("[seed] ")))' <<<"$grade" 2>/dev/null || echo "?")"
  esperar "programas do seed na grade dos próximos 10 dias" 7 "$sementes"
fi

echo "== 4. health só no :8081 e bypass do S-A06 pela :8080"
ready="$("${COMPOSE[@]}" exec -T api wget -qO- http://127.0.0.1:8081/health/ready || true)"
[[ "$ready" == *'"status":"Healthy"'* ]] && ok "/health/ready interno: Healthy" || falha "/health/ready interno: $ready"
for u in /api/v1/internal/playout/proxima /api/v1/INTERNAL/playout/proxima /api/v1//internal/playout/proxima \
         /api/v1/%69nternal/playout/proxima /api/v1/internal /health/ready /health/live /HEALTH/live; do
  esperar "pela 8080 $u" 404 "$(status -H "Authorization: Bearer x" "$BASE$u")"
done
if [[ -n "$PRODUCAO" ]]; then
  # Atrás do Caddy um Host de outro nome nem chega ao nginx (o Caddy responde vazio; o smoke-borda confere). O nginx se confere por dentro do `web`: o server default dele
  # (Host fora do PUBLIC_HOST) fecha a conexão sem resposta (444), e o wget sai com erro.
  if "${COMPOSE[@]}" exec -T web wget -q -O /dev/null --header 'Host: localhost:8081' http://127.0.0.1:8080/api/v1/internal/playout/proxima >/dev/null 2>&1; then
    falha "Host: localhost:8081 direto no nginx do web respondeu (esperado: conexão fechada, 444)"
  else
    ok "Host: localhost:8081 direto no nginx do web: conexão fechada (444)"
  fi
else
  esperar "Host: localhost:8081 na 8080" 404 "$(status -H 'Host: localhost:8081' "$BASE/api/v1/internal/playout/proxima")"
fi

echo "== F16: isolamento de rede"
alcanca() { "${COMPOSE[@]}" exec -T "$1" bash -c "timeout 3 bash -c 'exec 3<>/dev/tcp/$2/$3'" >/dev/null 2>&1 && echo sim || echo nao; }
esperar "liquidsoap → sqlserver:1433" nao "$(alcanca liquidsoap sqlserver 1433)"
esperar "liquidsoap → redis:6379" nao "$(alcanca liquidsoap redis 6379)"
esperar "liquidsoap → api:8080" nao "$(alcanca liquidsoap api 8080)"
esperar "liquidsoap → api:8081" sim "$(alcanca liquidsoap api 8081)"
web_alcanca() { "${COMPOSE[@]}" exec -T web sh -c "nc -z -w 3 $1 $2" >/dev/null 2>&1 && echo sim || echo nao; }
# Controle positivo: sem ele um `nc` ausente na imagem daria "nao" nos dois testes e o isolamento passaria sem ser provado.
esperar "web → api:8080 (controle positivo do nc)" sim "$(web_alcanca api 8080)"
esperar "web → api:8081 (S-M15)" nao "$(web_alcanca api 8081)"

echo "== 8. portas publicadas"
mapeamentos="$(docker ps --filter label=com.docker.compose.project=webradio --format '{{.Ports}}' | tr ',' '\n' | grep -- '->' | sed 's/^ *//' | sort -u)"
# IPv4 exato; IPv6 só pode ser o [::]:8080 que o Docker acrescenta à porta pública (ele pode ou não aparecer, conforme o host).
publicadas_v4="$(grep -oE '^(0\.0\.0\.0|127\.0\.0\.1):[0-9]+' <<<"$mapeamentos" | sort -u | tr '\n' ' ')"
publicadas_v6="$(grep -oE '^\[::\]:[0-9]+' <<<"$mapeamentos" | sort -u | tr '\n' ' ' || true)"
if [[ -n "$PRODUCAO" ]]; then
  # E5-D1/D12: só o Caddy publica, em 0.0.0.0:80 e 0.0.0.0:443, e NADA escuta em IPv6 (o docker-proxy do [::] entregaria o IP dele ao Caddy e o IP real do ouvinte se perderia).
  esperar "só 80 e 443 públicas, em 0.0.0.0 (base de produção)" "0.0.0.0:443 0.0.0.0:80 " "$publicadas_v4"
  [[ -z "$publicadas_v6" ]] && ok "nenhuma porta publicada em IPv6" || falha "porta publicada em IPv6: $publicadas_v6"
  escutando_v6="$(ss -H -ltn '( sport = :80 or sport = :443 )' 2>/dev/null | awk '{print $4}' | grep -E '^(\[|\*|::)' || true)"
  [[ -z "$escutando_v6" ]] && ok "nada escuta em IPv6 nas portas 80 e 443 do host" || falha "escuta em IPv6: $escutando_v6"
else
  esperar "só 8080 pública em 0.0.0.0 (+ 127.0.0.1 no dev)" "0.0.0.0:8080 127.0.0.1:1433 127.0.0.1:8005 127.0.0.1:9001 " "$publicadas_v4"
  [[ -z "$publicadas_v6" || "$publicadas_v6" == "[::]:8080 " ]] && ok "IPv6 publicado: só o [::]:8080 (ou nenhum)" || falha "IPv6 publicado inesperado: $publicadas_v6"
fi
# Qualquer mapeamento que não comece por um desses endereços (ex.: um IP de LAN) seria ignorado pelos greps acima.
estranhos="$(grep -vE '^(0\.0\.0\.0|127\.0\.0\.1|\[::\]):[0-9]+->' <<<"$mapeamentos" || true)"
[[ -z "$estranhos" ]] && ok "nenhuma porta publicada em outro endereço" || falha "porta publicada em endereço inesperado: $estranhos"

echo "== 7. docker compose config sem segredo literal"
config="$("${COMPOSE[@]}" config)"
vazou=0
for f in secrets/*; do
  v="$(cat "$f")"
  if [[ ${#v} -ge 16 ]] && grep -qF -- "$v" <<<"$config"; then vazou=1; falha "segredo de $(basename "$f") aparece no compose config"; fi
done
[[ $vazou -eq 0 ]] && ok "nenhum segredo no compose config"

echo "== base de PRODUÇÃO (docker-compose.yml sozinho): redes, portas, capabilities, logs, ambiente e segredos"
# O stack acima é o do dev; aqui a base é conferida sem o override (B3-08, B3-02/03/04/11). O JSON fica em arquivo: nunca é impresso.
docker compose -f docker-compose.yml --profile '*' config --format json > "$TMP/prod.json"
docker compose -f docker-compose.yml -f docker-compose.dev.yml --profile '*' config --format json > "$TMP/dev.json"
# Ao vivo (E2-F11) com valores de exemplo: o que importa é ONDE a porta é publicada, não o IP em si.
HARBOR_BIND_IP=203.0.113.10 HARBOR_PERMITIDOS=203.0.113.0/24 \
  docker compose -f docker-compose.yml -f docker-compose.live.yml --profile '*' config --format json > "$TMP/live.json"
topologia="$(python3 -I - "$TMP/prod.json" "$TMP/dev.json" "$TMP/live.json" <<'PY'
import json, re, sys

prod = json.load(open(sys.argv[1]))
dev = json.load(open(sys.argv[2]))
live = json.load(open(sys.argv[3]))
saida = []

def confere(descricao, condicao, detalhe=""):
    saida.append(("ok" if condicao else "falha") + "|" + descricao + ("" if condicao or not detalhe else f": {detalhe}"))

servicos = prod["services"]
def redes(nome):
    return set((servicos[nome].get("networks") or {}).keys())

# --- redes e portas (04 §Redes, S-M15)
confere("redes da base: exatamente edge, borda, app, dados, playout, midia-borda, antivirus, saida-freshclam e saida-backup (nenhuma diag-*)",
        set(prod["networks"]) == {"edge", "borda", "app", "dados", "playout", "midia-borda", "antivirus", "saida-freshclam", "saida-backup"}, str(sorted(prod["networks"])))
publicadas = {n: sorted((p.get("published"), p.get("target"), p.get("host_ip")) for p in s.get("ports", [])) for n, s in servicos.items() if s.get("ports")}
# E5-D1: só o edge (Caddy) publica porta na base, e explicitamente em 0.0.0.0 (no [::] o docker-proxy entrega o IP dele e o real_ip se perde). O web NÃO publica nada.
confere("só o edge publica porta, só a 80 e a 443, e em 0.0.0.0", publicadas == {"edge": [("443", 443, "0.0.0.0"), ("80", 80, "0.0.0.0")]}, str(publicadas))
confere("web nas redes edge, app e midia-borda, e NÃO na borda nem na playout", redes("web") == {"edge", "app", "midia-borda"}, str(sorted(redes("web"))))
# --- E5-F02: a borda HTTPS. Rede edge só com o edge e o web, com subnet fixa e não interna (o Caddy publica e sai à internet para o ACME); o Caddy endurecido; só o Let's Encrypt na base.
confere("rede edge: só o edge e o web", sorted(n for n in servicos if "edge" in redes(n)) == ["edge", "web"], str(sorted(n for n in servicos if "edge" in redes(n))))
confere("rede edge: subnet fixa e NÃO internal", bool(prod["networks"]["edge"].get("ipam", {}).get("config")) and not prod["networks"]["edge"].get("internal"))
e = servicos["edge"]
confere("edge: só na rede edge", redes("edge") == {"edge"}, str(sorted(redes("edge"))))
confere("edge: cap_drop ALL e só NET_BIND_SERVICE de volta, read_only, no-new-privileges, mem e pids limitados",
        e.get("cap_drop") == ["ALL"] and e.get("cap_add") == ["NET_BIND_SERVICE"] and e.get("read_only") and "no-new-privileges:true" in (e.get("security_opt") or [])
        and e.get("mem_limit") and e.get("pids_limit") and not e.get("privileged") and e.get("network_mode") != "host")
# Desde 2026-12-31 (#220) o edge é imagem própria (caddy compilado): o que se fixa por digest são as bases do infra/edge/Dockerfile (golang e alpine).
_df_edge = (e.get("build") or {}).get("dockerfile", "")
_froms_edge = [l.split()[1] for l in open(_df_edge).read().splitlines() if l.startswith("FROM ")] if _df_edge == "infra/edge/Dockerfile" else []
confere("edge: webradio-edge:local construído do infra/edge/Dockerfile, com todas as bases fixadas por digest",
        e.get("image") == "webradio-edge:local" and bool(_froms_edge) and all("@sha256:" in f for f in _froms_edge), str(e.get("image")) + " " + _df_edge + " " + str(_froms_edge))
confere("edge: só o Caddyfile e o tls-acme.caddy do repositório, em leitura (o `tls internal` é só do override do CI)",
        sorted((v["source"].rsplit("/", 1)[-1], v["target"], bool(v.get("read_only"))) for v in e["volumes"] if v["type"] == "bind")
        == [("Caddyfile", "/etc/caddy/Caddyfile", True), ("tls-acme.caddy", "/etc/caddy/tls.caddy", True)], str(e["volumes"]))
confere("edge: certificados em volume nomeado (sobrevivem à recriação do contêiner)", {v["source"] for v in e["volumes"] if v["type"] == "volume"} == {"edge-data", "edge-config"})
# --- E5-F03/E5-D10: o backup e a restauração. A ponte aceita entre os dados e a internet, só eles; identidade mínima; sem porta; nenhum segredo a mais em ninguém.
def segredos(n): return sorted(x["source"] for x in servicos[n].get("secrets", []))
quem_tem = lambda nome: sorted(n for n in servicos if nome in segredos(n))
confere("saida-backup: só o backup e o restaurar, e NÃO é internal (é por ela que o storage externo se alcança)",
        sorted(n for n in servicos if "saida-backup" in redes(n)) == ["backup", "restaurar"] and not prod["networks"]["saida-backup"].get("internal"))
confere("backup e restaurar: só nas redes dados e saida-backup, sem porta, não root, cap_drop ALL sem cap_add, read_only, no-new-privileges, mem e pids limitados, só com o seu perfil",
        all(redes(n) == {"dados", "saida-backup"} and not servicos[n].get("ports") and servicos[n].get("user") not in (None, "0", "0:0", "root") and servicos[n].get("cap_drop") == ["ALL"]
            and not servicos[n].get("cap_add") and servicos[n].get("read_only") and "no-new-privileges:true" in (servicos[n].get("security_opt") or []) and servicos[n].get("mem_limit")
            and servicos[n].get("pids_limit") and not servicos[n].get("privileged") for n in ("backup", "restaurar"))
        and servicos["backup"].get("profiles") == ["backup"] and servicos["restaurar"].get("profiles") == ["restore"])
confere("o `sa` só no sqlserver, no db-init e no restaurar; a credencial ROOT do MinIO só no minio, no minio-init e no restaurar (exceção aceita no 05 S-A04)",
        quem_tem("mssql_sa_password") == ["db-init", "restaurar", "sqlserver"] and quem_tem("minio_root_password") == ["minio", "minio-init", "restaurar"]
        and quem_tem("minio_root_user") == ["minio", "minio-init", "restaurar"])
confere("segredos do backup só em quem usa: sql_backup_senha (db-init, backup), minio_backup_* (minio-init, backup), restic_senha e backup_s3_* (backup, restaurar)",
        quem_tem("sql_backup_senha") == ["backup", "db-init"] and quem_tem("minio_backup_access_key") == quem_tem("minio_backup_secret_key") == ["backup", "minio-init"]
        and quem_tem("restic_senha") == quem_tem("backup_s3_access_key") == quem_tem("backup_s3_secret_key") == ["backup", "restaurar"])
confere("backup: o volume do .bak só em leitura; restaurar: em escrita (grava o .bak que o SQL Server lê); o backup-local só neles",
        any(v.get("source") == "sql-backup" and v.get("read_only") for v in servicos["backup"]["volumes"])
        and any(v.get("source") == "sql-backup" and not v.get("read_only") for v in servicos["restaurar"]["volumes"])
        and sorted(n for n in servicos if any(v.get("source") == "backup-local" for v in servicos[n].get("volumes", []))) == ["backup", "restaurar"])
confere("o `sqlserver` monta o volume sql-backup e espera o sql-backup-init; o init só com CAP_CHOWN e sem rede",
        any(v.get("source") == "sql-backup" for v in servicos["sqlserver"]["volumes"]) and "sql-backup-init" in servicos["sqlserver"].get("depends_on", {})
        and servicos["sql-backup-init"].get("cap_add") == ["CHOWN"] and servicos["sql-backup-init"].get("network_mode") == "none")
# --- E5: o host público sai de UM valor, o DOMINIO (Storage__PublicEndpoint, AllowedHosts, hostname do Icecast, server_name e Host canônico do nginx)
dominio = e["environment"]["DOMINIO"]
confere("host público derivado do DOMINIO (api, worker, web, icecast), com https e sem porta",
        servicos["api"]["environment"]["Storage__PublicEndpoint"] == f"https://{dominio}/storage"
        and servicos["worker"]["environment"]["Storage__PublicEndpoint"] == f"https://{dominio}/storage"
        and servicos["api"]["environment"]["AllowedHosts"].split(";")[0] == dominio
        and servicos["web"]["environment"]["PUBLIC_HOST"] == servicos["web"]["environment"]["PUBLIC_AUTHORITY"] == dominio
        and servicos["icecast"]["environment"]["ICECAST_HOSTNAME"] == dominio)
# O esquema que a API enxerga é https fixo na base (senão todo refresh e logout dá 403 na checagem de origem); o dev volta a $scheme e à porta 8080.
confere("web: PROTO_PUBLICO=https fixo na base e o nginx só confia na EDGE_SUBNET", servicos["web"]["environment"].get("PROTO_PUBLICO") == "https" and servicos["web"]["environment"].get("EDGE_SUBNET"))
confere("dev: web volta a publicar a 8080, a usar $$scheme e a não confiar em nenhum X-Forwarded-For; o edge fica no perfil `edge` (sem Caddy no dev)",
        [(p.get("published"), p.get("target")) for p in dev["services"]["web"].get("ports", [])] == [("8080", 8080)]
        and dev["services"]["web"]["environment"].get("PROTO_PUBLICO") == "$$scheme" and dev["services"]["edge"].get("profiles") == ["edge"]
        and dev["services"]["web"]["environment"].get("EDGE_SUBNET") == "127.0.0.1/32")
confere("liquidsoap só na playout", redes("liquidsoap") == {"playout"}, str(sorted(redes("liquidsoap"))))
# E4-D16: tom de teste nunca em produção. A rotação local são DUAS coisas (a variável e o volume), e as duas só existem no dev (e no override do CI).
def rotacao_local(s): return (s.get("environment", {}).get("ROTACAO_LOCAL"), any(v.get("target") == "/musica-teste" for v in s.get("volumes", [])))
confere("base: liquidsoap sem rotação local (nem ROTACAO_LOCAL nem /musica-teste)", rotacao_local(servicos["liquidsoap"]) == (None, False), str(rotacao_local(servicos["liquidsoap"])))
confere("dev: liquidsoap com ROTACAO_LOCAL=1 e os tons em /musica-teste", rotacao_local(dev["services"]["liquidsoap"]) == ("1", True), str(rotacao_local(dev["services"]["liquidsoap"])))
confere("harbor-borda nas redes borda e playout", redes("harbor-borda") == {"borda", "playout"}, str(sorted(redes("harbor-borda"))))
# --- E2-F11: a porta do ao vivo só existe com o live.yml, só ela a mais e só no IP configurado; a API passa a "atrás do proxy"
publicadas_live = {n: [(p.get("published"), p.get("target"), p.get("host_ip")) for p in s.get("ports", [])]
                   for n, s in live["services"].items() if s.get("ports")}
confere("live.yml: só o edge 80 e 443 e o harbor-borda 8005 em HARBOR_BIND_IP",
        {n: sorted(v) for n, v in publicadas_live.items()} == {"edge": [("443", 443, "0.0.0.0"), ("80", 80, "0.0.0.0")], "harbor-borda": [("8005", 8005, "203.0.113.10")]}, str(publicadas_live))
confere("live.yml: api com Harbor__AtrasDoProxy=true", live["services"]["api"]["environment"].get("Harbor__AtrasDoProxy") == "true")
confere("live.yml: harbor-borda recebe HARBOR_BIND_IP (o entrypoint recusa 0.0.0.0 e ::)",
        live["services"]["harbor-borda"]["environment"].get("HARBOR_BIND_IP") == "203.0.113.10")
confere("só o dev define HARBOR_LIBERAR_TUDO (lista aberta no harbor-borda)",
        dev["services"]["harbor-borda"]["environment"].get("HARBOR_LIBERAR_TUDO") == "1"
        and not servicos["harbor-borda"]["environment"].get("HARBOR_LIBERAR_TUDO")
        and not live["services"]["harbor-borda"]["environment"].get("HARBOR_LIBERAR_TUDO"))
confere("base: api sem Harbor__AtrasDoProxy=true", servicos["api"]["environment"].get("Harbor__AtrasDoProxy") in (None, "false"))
confere("dev: liquidsoap sem porta publicada (o ao vivo entra pelo harbor-borda)", not dev["services"]["liquidsoap"].get("ports"))
confere("api em app, dados e playout", redes("api") == {"app", "dados", "playout"}, str(sorted(redes("api"))))
confere("worker na dados e na antivirus", redes("worker") == {"dados", "antivirus"}, str(sorted(redes("worker"))))
# --- E4-F06: o antivírus. O clamd só na rede interna antivirus (com o worker); o freshclam é o único com saída à internet (borda) e não toca a rede interna.
confere("clamd só na rede antivirus", redes("clamd") == {"antivirus"}, str(sorted(redes("clamd"))))
confere("freshclam só na rede saida-freshclam (internet, e mais ninguém nela)", redes("freshclam") == {"saida-freshclam"}
        and sorted(n for n in servicos if "saida-freshclam" in redes(n)) == ["freshclam"], str(sorted(redes("freshclam"))))
confere("saida-freshclam NÃO é internal (é o freshclam que sai à internet)", not prod["networks"]["saida-freshclam"].get("internal"))
confere("rede antivirus: só o worker e o clamd",
        sorted(n for n in servicos if "antivirus" in redes(n)) == ["clamd", "worker"], str(sorted(n for n in servicos if "antivirus" in redes(n))))
confere("clamd lê a base só em leitura; o freshclam a escreve",
        any(v.get("target") == "/var/lib/clamav" and v.get("read_only") for v in servicos["clamd"]["volumes"])
        and any(v.get("target") == "/var/lib/clamav" and not v.get("read_only") for v in servicos["freshclam"]["volumes"]))
confere("clamd e freshclam: não root, cap_drop ALL, read_only, no-new-privileges, mem e pids limitados",
        all(servicos[n].get("user") == "100:101" and servicos[n].get("cap_drop") == ["ALL"] and servicos[n].get("read_only")
            and "no-new-privileges:true" in (servicos[n].get("security_opt") or []) and servicos[n].get("mem_limit") and servicos[n].get("pids_limit")
            for n in ("clamd", "freshclam")))
# A exceção do smoke (assinatura sem data, porque o CI não baixa a base) NUNCA existe na base nem na base + live, e o .ndb de teste não é montado.
for nome_cfg, cfg in (("base", prod), ("base + live", live)):
    texto = json.dumps(cfg)
    confere(f"{nome_cfg}: sem Seguranca__AceitarAssinaturaSemData", "AceitarAssinaturaSemData" not in texto)
    confere(f"{nome_cfg}: sem o .ndb de teste montado", ".ndb" not in texto)
confere("sanitizer sem rede (network_mode none)", servicos["sanitizer"].get("network_mode") == "none")
for n in ("app", "dados", "playout", "midia-borda", "antivirus"):
    confere(f"rede {n} é internal", bool(prod["networks"][n].get("internal")))

# --- gatilho (ii) do risco aceito do TrustServerCertificate (B3-03): nenhum contêiner da dados com capability de rede
perigosas = {"NET_RAW", "NET_ADMIN", "ALL", "SYS_ADMIN"}
for nome, s in sorted(servicos.items()):
    if "dados" not in redes(nome):
        continue
    adicionadas = set(s.get("cap_add") or [])
    # privileged devolve NET_RAW/NET_ADMIN mesmo com cap_drop ALL, e pid host enxerga os processos do host.
    confere(f"{nome} (rede dados): sem NET_RAW/NET_ADMIN, privileged, pid host nem network_mode host; cap_drop ALL",
            not (adicionadas & perigosas) and s.get("network_mode") != "host" and not s.get("privileged") and s.get("pid") != "host"
            and "ALL" in (s.get("cap_drop") or []),
            f"cap_add={sorted(adicionadas)} network_mode={s.get('network_mode')} privileged={s.get('privileged')} pid={s.get('pid')}")

# --- TrustServerCertificate com o MESMO valor em api, worker e migrator; Encrypt=True fixo (B3-03)
def valor(cs, chave):
    m = re.search(rf"(?:^|;)\s*{re.escape(chave)}\s*=\s*([^;]*)", cs, re.I)
    return m.group(1).strip().lower() if m else None
api_cs = servicos["api"]["environment"]["ConnectionStrings__RadioDb"]
worker_cs = servicos["worker"]["environment"]["ConnectionStrings__RadioDb"]
migrator = (servicos["migrator"]["environment"].get("DB_TRUST_SERVER_CERTIFICATE") or "").lower()
confere("TrustServerCertificate igual em api, worker e migrator",
        valor(api_cs, "TrustServerCertificate") == valor(worker_cs, "TrustServerCertificate") == migrator != "",
        f"api={valor(api_cs, 'TrustServerCertificate')} worker={valor(worker_cs, 'TrustServerCertificate')} migrator={migrator}")
confere("Encrypt=True fixo na api e no worker", valor(api_cs, "Encrypt") == "true" and valor(worker_cs, "Encrypt") == "true")

# --- B3-02: rotação de log em todo serviço
for nome, s in sorted(servicos.items()):
    opcoes = (s.get("logging") or {}).get("options") or {}
    confere(f"{nome}: logging com max-size e max-file", "max-size" in opcoes and "max-file" in opcoes)

# --- B3-04: o Worker é host genérico e lê DOTNET_ENVIRONMENT
confere("worker: DOTNET_ENVIRONMENT=Production na base", servicos["worker"]["environment"].get("DOTNET_ENVIRONMENT") == "Production")
confere("worker: DOTNET_ENVIRONMENT=Development com o dev.yml", dev["services"]["worker"]["environment"].get("DOTNET_ENVIRONMENT") == "Development")
confere("api: ASPNETCORE_ENVIRONMENT=Production na base e Development com o dev.yml",
        servicos["api"]["environment"].get("ASPNETCORE_ENVIRONMENT") == "Production"
        and dev["services"]["api"]["environment"].get("ASPNETCORE_ENVIRONMENT") == "Development")

# --- B3-11: o Worker só recebe o segredo que o código lê
alvos = sorted(x["target"] for x in servicos["worker"].get("secrets", []))
confere("worker: só o banco e a credencial do svc-worker no MinIO (sem JWT, pepper nem Redis)", alvos == ["Banco__Senha", "Storage__AccessKey", "Storage__SecretKey"], str(alvos))
# O mc (Go) do minio-init passa de 128m no `policy attach`: com 128m ele morria por OOM (4 de 4 contra um MinIO novo); medido, 144m passa e 256m dá folga.
confere("minio-init: mem_limit >= 256m (o mc morria por OOM em 128m)", int(servicos["minio-init"].get("mem_limit") or 0) >= 256 * 1024 * 1024, str(servicos["minio-init"].get("mem_limit")))
confere("worker: depende do migrator, do minio-init, do sanitizer (healthy) e do clamd (opcional, só para o dev sem scanner)",
        set(servicos["worker"].get("depends_on", {})) == {"migrator", "minio-init", "sanitizer", "clamd"}
        and servicos["worker"]["depends_on"]["clamd"].get("required") is False
        and servicos["worker"]["depends_on"]["sanitizer"].get("condition") == "service_healthy")
# O boot do Liquidsoap pica em ~420 MiB: com menos que isso sem swap ele é morto (exit 137, sem log).
confere("liquidsoap: mem_limit >= 512m (o boot pica em ~420 MiB)", int(servicos["liquidsoap"].get("mem_limit") or 0) >= 512 * 1024 * 1024, str(servicos["liquidsoap"].get("mem_limit")))
# E4-D1: o tmpfs do job conta no cgroup do Worker (768m) e os dois contêineres montam o MESMO volume em /jobs; o Worker sabe onde está.
confere("worker: mem_limit >= 768m", int(servicos["worker"].get("mem_limit") or 0) >= 768 * 1024 * 1024, str(servicos["worker"].get("mem_limit")))
montagens = lambda n: {(v.get("source"), v.get("target")) for v in servicos[n].get("volumes", [])}
confere("worker e sanitizer montam sanitizer-jobs em /jobs", ("sanitizer-jobs", "/jobs") in montagens("worker") and ("sanitizer-jobs", "/jobs") in montagens("sanitizer"),
        f"worker={sorted(montagens('worker'))} sanitizer={sorted(montagens('sanitizer'))}")
confere("worker: Sanitizer__DiretorioDeJobs=/jobs", servicos["worker"]["environment"].get("Sanitizer__DiretorioDeJobs") == "/jobs")
confere("sanitizer-jobs é um volume tmpfs (nada do original hostil em disco)", prod["volumes"]["sanitizer-jobs"].get("driver_opts", {}).get("type") == "tmpfs")

print("\n".join(saida))
PY
)" || { falha "a checagem da base de produção não rodou (python3)"; topologia=""; }
while IFS='|' read -r resultado texto; do
  [[ -z "$resultado" ]] && continue
  [[ "$resultado" == "ok" ]] && ok "$texto" || falha "$texto"
done <<<"$topologia"

echo "== sessões no SQL Server (Application Name por serviço, B3-03) e ambiente do Worker no log (B3-04)"
consulta="SET NOCOUNT ON; SELECT DISTINCT program_name FROM sys.dm_exec_sessions WHERE program_name LIKE N'WebRadio.%' OR program_name COLLATE Latin1_General_BIN LIKE N'webradio%'"
sessoes="$("${COMPOSE[@]}" exec -T -e CONSULTA="$consulta" sqlserver bash -c 'SQLCMDPASSWORD="$(cat /run/secrets/mssql_sa_password)" /opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa -b -h -1 -W -Q "$CONSULTA"' || true)"
grep -qx 'WebRadio.Api' <<<"$sessoes" && ok "sessão WebRadio.Api" || falha "nenhuma sessão com Application Name WebRadio.Api"
grep -qx 'WebRadio.Worker.Lideranca' <<<"$sessoes" && ok "sessão WebRadio.Worker.Lideranca (conexão do líder)" || falha "nenhuma sessão WebRadio.Worker.Lideranca"
if grep -q '^webradio' <<<"$sessoes"; then falha "sessão com o Application Name antigo (webradio…): $(grep '^webradio' <<<"$sessoes" | tr '\n' ' ')"; else ok "nenhum Application Name antigo (webradio, webradio-worker-leader)"; fi
logs_worker="$("${COMPOSE[@]}" logs worker 2>&1 || true)" # em variável: `logs | grep -q` com pipefail daria SIGPIPE
ambiente_esperado="Development"; [[ -n "$PRODUCAO" ]] && ambiente_esperado="Production"
grep -q "Hosting environment: $ambiente_esperado" <<<"$logs_worker" && ok "Worker sobe como $ambiente_esperado" || falha "o log do Worker não mostra 'Hosting environment: $ambiente_esperado'"

echo
if [[ $falhas -gt 0 ]]; then echo "smoke: $falhas falha(s)."; exit 1; fi
echo "smoke: tudo ok."
