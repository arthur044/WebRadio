# syntax=docker/dockerfile:1
# Build de contexto = raiz do repositório (o Compose do Forge referencia
# ../infra/nginx a partir daqui), dockerfile: frontend/Dockerfile.

FROM node:22.24.0-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ .
# Nome da rádio no <title>, na meta description, no favicon e no player (E5-P01); sem o argumento vale o padrão "WebRadio".
ARG VITE_NOME_RADIO
# Build puro, sem limpeza pós-build (Guardian H2): o vite.config.ts de produção não
# tem a entry do probe nem a fixture de áudio — elas só existem no
# vite.config.e2e.ts, usado pelo Playwright local, nunca por este Dockerfile.
RUN npm run build

# Fixado por digest (a tag é mutável): nginxinc/nginx-unprivileged:1.31.7-alpine3.24 (nginx mainline 1.31.7 sobre Alpine 3.24.2).
# Era 1.27.5-alpine3.21 (jun/2025): sem imagem corrigida na linha 3.21 (B3, trivy).
FROM nginxinc/nginx-unprivileged:1.31.7-alpine3.24@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e
# Correções que a base ainda não traz (trivy HIGH/CRITICAL, com correção disponível no Alpine 3.24):
# libexpat CVE-2026-77214 (2.8.5-r0, corrigido em 2.9.0-r0), libx11 CVE-2026-88806 (1.8.13-r0, corrigido
# em 1.8.14-r0), brotli-libs CVE-2026-111497 (1.2.0-r1, corrigido em 1.2.1-r0) e curl/libcurl
# CVE-2026-92392 (8.22.0-r0, corrigido em 8.23.0-r0) e musl/musl-utils CVE-2026-107891 (HIGH, 1.2.6-r2, corrigido
# em 1.2.6-r3; a base ainda está em Alpine 3.24.2, a 3.24.3 já traz o musl novo). A versão mínima é explícita (B3-09): se a correção
# sumir do mirror, o build falha em vez de passar com o pacote vulnerável. Remover este bloco (USER root,
# apk e o USER 101 de volta) quando a base fixada acima trouxer as versões corrigidas; num bump da base
# (Dependabot), se o trivy estiver limpo sem o bloco, ele sai no mesmo PR. Em 2026-10-29 a tag alpine3.24
# (nginx 1.31.7) já trazia libexpat e libx11 corrigidos, mas ainda não brotli-libs nem curl. Em 2026-11-06 a tag
# 1.31.6-alpine3.24 continua com o digest acima (Alpine 3.24.2, musl 1.2.6-r2). Em 2026-11-19 a 1.31.7 (digest acima, Alpine 3.24.2) ainda traz musl 1.2.6-r2,
# curl 8.22.0-r0, brotli-libs 1.2.0-r1 e libxslt 1.1.43-r3 (3 CVEs HIGH do chromium, corrigidos em 1.1.43-r4): o bloco fica, com a libxslt.
USER root
# 2026-12-31 (#220): busybox CVE-2026-124747 e libssl3/libcrypto3 CVE-2026-107494 vêm pelo `apk upgrade` (todos os pacotes da base na revisão corrente).
RUN apk upgrade --no-cache && apk add --no-cache --upgrade 'libexpat>=2.9.0-r0' 'libx11>=1.8.14-r0' 'brotli-libs>=1.2.1-r0' 'curl>=8.23.0-r0' 'libcurl>=8.23.0-r0' 'musl>=1.2.6-r3' 'musl-utils>=1.2.6-r3' 'libxslt>=1.1.43-r4'
USER 101
# Hosts públicos válidos (server_name aceita lista espaço-separada) — o compose
# sobrescreve em outros ambientes; ver comentário de Host header injection em
# infra/nginx/default.conf.template.
ENV PUBLIC_HOST="localhost 127.0.0.1"
# Host:porta EXATA que o proxy repassa aos upstreams (revisão do Sentinel — nunca o
# que o cliente mandou). Tem que bater com Storage__PublicEndpoint do backend.
ENV PUBLIC_AUTHORITY="localhost:8080"
# Subnet da rede `edge` (a do Caddy): o nginx só confia no X-Forwarded-For de quem vem dela (set_real_ip_from, E5-D2). O padrão FALHA FECHADO: só o loopback é confiável (a
# imagem rodada sem o Compose não confia em X-Forwarded-For de ninguém). O docker-compose.yml de produção define a subnet real; o de dev fixa o mesmo 127.0.0.1/32.
ENV EDGE_SUBNET="127.0.0.1/32"
# Esquema que a API enxerga (X-Forwarded-Proto). `$scheme` (literal, o nginx o resolve) fora do Compose de produção, que fixa `https`; ver proxy-api.inc.template.
ENV PROTO_PUBLICO="\$scheme"
COPY --from=build /app/dist /usr/share/nginx/html
COPY infra/nginx/nginx.conf /etc/nginx/nginx.conf
COPY infra/nginx/security-headers.conf /etc/nginx/security-headers.conf
COPY infra/nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY infra/nginx/proxy-api.inc.template /etc/nginx/templates/proxy-api.inc.template

EXPOSE 8080
