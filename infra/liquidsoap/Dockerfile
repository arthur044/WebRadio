# syntax=docker/dockerfile:1
# E4-F01 — Liquidsoap próprio: a imagem oficial v2.4.6 (Debian 13, uid 100) com os pacotes que o trivy marca como CRITICAL/HIGH
# corrigíveis já atualizados. A base fica por digest; o `apt-get install --only-upgrade` pega a revisão corrente de segurança do
# Debian (a oficial é publicada de tempos em tempos e fica para trás). Contexto de build = RAIZ do repositório:
#   docker build -f infra/liquidsoap/Dockerfile -t webradio-liquidsoap:local .
# O radio.liq e a playlist de teste entram por volume (docker-compose.yml), como antes. Sem root em execução: volta para o uid 100.
FROM savonet/liquidsoap:v2.4.7@sha256:df13c9fd44a38b0dc5f7bf6f9123906384bd7618041647ca3fa999d8e1b94797

USER root
# Só o que o trivy aponta como corrigível (HIGH e CRITICAL; em 2026-11-23 o krb5 1.21.3-5+deb13u1, corrigido em deb13u2: libgssapi-krb5-2, libk5crypto3, libkrb5-3, libkrb5support0; em 2026-11-30 o libzstd1 1.5.7+dfsg-1, CVE-2026-124851, corrigido em deb13u1); a lista de índices não fica na imagem. Quando a oficial vier com a correção, o
# pacote já está na última versão e o comando não muda nada.
# 2026-12-31 (#220): a v2.4.7 (Debian 13.8) traz a glibc 2.41-12+deb13u5 (CVE-2026-136270, corrigida em deb13u6). A lista nominal deu lugar ao
# `apt-get upgrade`: todos os pacotes da base sobem para a revisão corrente de segurança do Debian, como o `apk upgrade` das imagens Alpine.
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*
USER liquidsoap
