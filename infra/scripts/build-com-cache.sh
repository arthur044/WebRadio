#!/usr/bin/env bash
# =============================================================================
# WebRadio — infra/scripts/build-com-cache.sh (CI Win: cache das camadas do build das imagens no CI)
#
# Constrói as imagens do compose como o `docker compose build`, mas num builder BuildKit (driver docker-container) que lê e grava o cache de
# camadas num diretório local, que o workflow guarda com o actions/cache. As etapas caras que quase nunca mudam (o ffmpeg do sanitizer, o mc do
# minio-init, o restore do .NET) saem do cache; o que mudou no PR é reconstruído como antes. As imagens vão para o Docker do runner com as
# mesmas tags (webradio-*:local), então os passos seguintes não mudam.
#
# Uso (na raiz):  [CACHE_GRAVAR=1] infra/scripts/build-com-cache.sh <dir-do-cache> <argumentos do compose: -f ... [--profile ...]>
#   Lê o cache de <dir>/<serviço> (se existir). Sem cache (primeira vez, ou chave nova), constrói do zero: nunca falha por falta dele.
#   Com CACHE_GRAVAR=1 também grava o cache novo (mode=max, todas as etapas) em <dir>.novo/<serviço> e no fim troca um pelo outro (o cache local
#   do BuildKit só cresce se a pasta for reaproveitada). Gravar custa ~1-2 min (medido: 76 s e 122 s para o minio-init e o sanitizer), quase o
#   que o cache economiza, por isso só a main grava; os PRs só leem.
#   CACHE_SERVICOS="a b c" limita o cache a esses serviços (os outros constroem como sempre, sem ler nem gravar cache). Medido no CI (#228): com
#   todas as imagens o cache tinha 6,5 GiB (as camadas do SDK do .NET e do Node) e só lê-lo custava 60-80 s; o limite de cache do repositório é 10 GB.
# =============================================================================
set -euo pipefail

CACHE="${1:?uso: build-com-cache.sh <dir-do-cache> <argumentos do compose>}"
shift
[[ $# -gt 0 ]] || { echo "uso: build-com-cache.sh <dir-do-cache> <argumentos do compose>" >&2; exit 2; }
BUILDER="webradio-ci"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

docker buildx inspect "$BUILDER" >/dev/null 2>&1 || docker buildx create --name "$BUILDER" --driver docker-container >/dev/null

GRAVAR="${CACHE_GRAVAR:-0}"
rm -rf "$CACHE.novo"
mkdir -p "$CACHE"
[[ "$GRAVAR" == 1 ]] && mkdir -p "$CACHE.novo"
# Um override só com cache_from/cache_to de cada serviço que tem build (a lista sai do próprio compose, com os mesmos -f e perfis).
docker compose "$@" config --format json | python3 -I -c '
import json, sys
cache, novo, gravar = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
so = set(sys.argv[4].split())
servicos = json.load(sys.stdin)["services"]
saida = {"services": {}}
for nome, s in sorted(servicos.items()):
    if "build" not in s or (so and nome not in so):
        continue
    build = {"cache_from": [f"type=local,src={cache}/{nome}"]}
    if gravar:
        build["cache_to"] = [f"type=local,dest={novo}/{nome},mode=max"]
    saida["services"][nome] = {"build": build}
json.dump(saida, sys.stdout)
' "$CACHE" "$CACHE.novo" "$GRAVAR" "${CACHE_SERVICOS:-}" > "$TMP/cache.json"

# O compose constrói pelo `buildx bake`, que exige permissão explícita para ler e gravar pastas fora do contexto (o cache em $RUNNER_TEMP).
# BUILDX_BAKE_ENTITLEMENTS_FS=0 dá essa permissão só a este comando, cujas pastas vêm do próprio script (o cache e o novo cache).
BUILDX_BAKE_ENTITLEMENTS_FS=0 docker compose "$@" -f "$TMP/cache.json" build --builder "$BUILDER"

if [[ "$GRAVAR" == 1 ]]; then
  rm -rf "$CACHE"
  mv "$CACHE.novo" "$CACHE"
fi
du -sh "$CACHE" 2>/dev/null | awk '{print "cache de build: " $1}'
