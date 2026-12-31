# syntax=docker/dockerfile:1
# E5-D1/E5-D9 — edge (Caddy, a borda TLS e o ÚNICO contêiner exposto à internet). Contexto = RAIZ do repositório:
#   docker build -f infra/edge/Dockerfile -t webradio-edge:local .
#
# Por que compilar em vez de usar a imagem oficial (2026-12-31, #220): a caddy:2.11.9-alpine (a mais nova; a `latest` é a mesma imagem linux/amd64,
# fc9cbc10 de 2026-11-05) traz Go 1.27.4, golang.org/x/net 0.60.0 e Alpine 3.24 sem as correções, e o trivy acusou 20 HIGH corrigíveis além do
# CVE-2026-78661 (que tinha exceção com prazo). Aqui o MESMO commit do tag v2.11.9 é compilado com o Go 1.27.5, o x/net forçado para 0.64.0 e o compress para 1.20.2 (CVE-2026-116591), no
# padrão do mc, do sqlcmd e do restic. Sem xcaddy e sem plugin: só os módulos padrão (o Caddyfile usa reverse_proxy, header, log com filtro e tls).
# Voltar para a imagem oficial por digest quando ela trouxer Go >= 1.27.5 e x/net >= 0.64.0 (conferir com o trivy).
#
# Go >= 1.27.5 fixado por digest (o mesmo do mc). GOTOOLCHAIN=local: nunca baixa outro toolchain no build.
FROM golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS caddy
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
# caddyserver/caddy, tag v2.11.9 = commit 0d98caea58f794f88e709b1bef2880996a471bca (o ^{} do tag anotado; hash completo: imutável).
ADD https://github.com/caddyserver/caddy.git#0d98caea58f794f88e709b1bef2880996a471bca /src
WORKDIR /src
RUN go mod edit -require=golang.org/x/net@v0.64.0 -require=github.com/klauspost/compress@v1.20.2 \
 && go mod tidy \
 && go build -trimpath -ldflags="-s -w" -o /out/caddy ./cmd/caddy \
 && /out/caddy version \
 && /out/caddy list-modules | grep -qx 'http.handlers.reverse_proxy' \
 && /out/caddy list-modules | grep -qx 'caddy.logging.encoders.filter' \
 && /out/caddy list-modules | grep -qx 'http.handlers.headers' \
 && /out/caddy list-modules | grep -qx 'tls.issuance.acme' \
 && go version /out/caddy | grep -q ' go1\.27\.5$' \
 && go version -m /out/caddy | grep -E '^\s+dep\s+golang.org/x/net\s+v0\.(6[4-9]|[7-9][0-9])\.' \
 && go version -m /out/caddy | grep -E '^\s+dep\s+github.com/klauspost/compress\s+v1\.(20\.[2-9]|2[1-9]\.)'

FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
# Correções de segurança da base (o trivy falha em HIGH corrigível nesta imagem): sobe os pacotes já presentes para a revisão corrente do Alpine.
# ca-certificates: o ACME fala com o Let's Encrypt. O `nc` do healthcheck é do busybox.
RUN apk upgrade --no-cache && apk add --no-cache ca-certificates
COPY --from=caddy --chmod=0555 /out/caddy /usr/bin/caddy
# Mesmo layout da imagem oficial: certificados em /data, configuração autosalva em /config (os volumes edge-data e edge-config), Caddyfile em /etc/caddy.
RUN mkdir -p /config/caddy /data/caddy /etc/caddy /srv
ENV XDG_CONFIG_HOME=/config XDG_DATA_HOME=/data
EXPOSE 80 443
WORKDIR /srv
# Como na oficial, roda como root DENTRO do contêiner; o compose tira todas as capabilities menos NET_BIND_SERVICE e deixa o rootfs só leitura.
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
