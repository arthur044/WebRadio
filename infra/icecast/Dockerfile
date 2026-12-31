# syntax=docker/dockerfile:1
# E1-F14 — Icecast próprio (Alpine, sem root). Contexto de build = RAIZ do repositório:
#   docker build -f infra/icecast/Dockerfile -t webradio-icecast .
# O icecast.xml NUNCA entra na imagem com senha: o entrypoint o renderiza no tmpfs (/tmp) a partir de /run/secrets.
FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e

# icecast 2.5.x; o pacote cria o usuário de sistema "icecast" (uid 100). Versão fixada (B3-09): a base é por digest e o pacote
# flutuaria mesmo com a base fixada. O repositório do Alpine 3.25 guarda só a revisão corrente: quando uma correção sair (-r1) este build
# falha com "no such package" e a revisão nova é conferida e fixada aqui, de propósito (não existe Dependabot para apk).
# Correções de segurança da base (o trivy falha em HIGH corrigível nesta imagem): `apk upgrade` sobe os pacotes para a revisão corrente do Alpine.
# Ele vem DEPOIS do icecast: o usuário precisa nascer com uid 100 e gid 101 (o tmpfs do compose e do teste.sh é `uid=100,gid=101,mode=0700`);
# a conferência do `id` quebra o build se isso mudar, em vez de o contêiner morrer com "mkdir: can't create directory '/tmp/icecast'".
RUN apk add --no-cache icecast=2.5.0-r0 \
    && [ "$(id -u icecast)" = 100 ] && [ "$(id -g icecast)" = 101 ] \
    && apk upgrade --no-cache \
    && rm -f /etc/icecast.xml \
    && mkdir -p -m 0755 /etc/icecast

COPY --chmod=0444 infra/icecast/icecast.xml.template /etc/icecast/icecast.xml.template
COPY --chmod=0555 infra/icecast/entrypoint.sh /usr/local/bin/entrypoint.sh

USER icecast
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -q -O /dev/null http://127.0.0.1:8000/status-json.xsl || exit 1
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
