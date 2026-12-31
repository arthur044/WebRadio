# syntax=docker/dockerfile:1
# E5-F03 — imagem do `backup` e do `restaurar`: restic + sqlcmd + mc + os dois scripts. Contexto = RAIZ do repositório:
#   docker build -f infra/backup/Dockerfile --build-context mc-img=docker-image://webradio-minio-init:local -t webradio-backup:local .
# (no Compose, o `additional_contexts: mc-img: service:minio-init` constrói o minio-init antes e passa a imagem.)
#
# Os três binários são Go estáticos, sem root e sem apt:
#   - restic 0.20.0: COMPILADO aqui desde 2026-12-31 (#220). O binário da release (a última, de 2026-11-19) vem com Go 1.27.4 e golang.org/x/net 0.62.0 e o
#     trivy acusou HIGH corrigíveis (stdlib CVE-2026-97044/97048/97049/97050/97053). O commit do tag v0.20.0 (hash completo: imutável), compilado com o Go do `mc` e o
#     x/net forçado para 0.64.0, segue o mesmo padrão do sqlcmd. Voltar para o binário da release (ADD --checksum) quando sair uma com Go >= 1.27.5 e x/net >= 0.64.0.
#   - go-sqlcmd 1.11.0: COMPILADO aqui, não baixado. O binário da release vem com Go 1.26.0 e golang.org/x/net 0.60.0 e o trivy do CI acusou 27 HIGH corrigíveis (stdlib e x/net/html);
#     o mesmo commit da tag (hash completo: imutável), compilado com o Go do `mc` e o x/net forçado para >= 0.64.0 (2026-12-31, #220; antes 0.62.0), sai limpo. Mesmo padrão do `mc` no infra/minio/Dockerfile.
#   - mc: o MESMO binário do minio-init (compilado a partir do commit fixado, com as dependências corrigidas para o trivy): não se baixa outro mc sem essas correções.
# Go >= 1.27.5 fixado por digest (o mesmo do mc). GOTOOLCHAIN=local: nunca baixa outro toolchain no build.
FROM golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS restic
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
# restic/restic, tag v0.20.0 = commit 9c88ff768f10c192dc6a87619a65a16374080e33 (o ^{} do tag anotado).
ADD https://github.com/restic/restic.git#9c88ff768f10c192dc6a87619a65a16374080e33 /src
WORKDIR /src
RUN go mod edit -require=golang.org/x/net@v0.64.0 \
 && go mod tidy \
 && go build -trimpath -ldflags="-s -w -X main.version=0.20.0" -o /out/restic ./cmd/restic \
 && /out/restic version \
 && go version -m /out/restic | grep -E '^\s+dep\s+golang.org/x/net\s+v0\.(6[4-9]|[7-9][0-9])\.'

# Go >= 1.27.5 fixado por digest (o mesmo do mc). GOTOOLCHAIN=local: nunca baixa outro toolchain no build.
FROM golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS sqlcmd
ENV CGO_ENABLED=0 GOTOOLCHAIN=local
# microsoft/go-sqlcmd, tag v1.11.0 = commit a97013a80b01f3aaac4fb17e9ef422283f15cb2f.
ADD https://github.com/microsoft/go-sqlcmd.git#a97013a80b01f3aaac4fb17e9ef422283f15cb2f /src
WORKDIR /src
RUN go mod edit -require=golang.org/x/net@v0.64.0 \
 && go mod tidy \
 && go build -trimpath -ldflags="-s -w" -o /out/sqlcmd ./cmd/modern \
 && /out/sqlcmd --version \
 && go version -m /out/sqlcmd | grep -E '^\s+dep\s+golang.org/x/net\s+v0\.(6[4-9]|[7-9][0-9])\.'

FROM alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
# Correções de segurança da base (o trivy falha em HIGH corrigível nesta imagem): sobe os pacotes já presentes para a revisão corrente do Alpine.
RUN apk upgrade --no-cache
# bash (os scripts usam arrays e [[ ]]); o resto do que precisam (flock, date, du, tr, grep) é do busybox.
RUN apk add --no-cache bash
COPY --from=restic --chmod=0555 /out/restic /usr/local/bin/restic
COPY --from=sqlcmd --chmod=0555 /out/sqlcmd /usr/local/bin/sqlcmd
COPY --from=mc-img --chmod=0555 /usr/local/bin/mc /usr/local/bin/mc
COPY --chmod=0555 infra/backup/backup.sh /usr/local/bin/backup.sh
COPY --chmod=0555 infra/backup/restaurar.sh /usr/local/bin/restaurar.sh
# O volume backup-local nasce com este dono (o Docker copia o dono da pasta da imagem para um volume novo): o uid 10001 é o do `mssql`, dono do volume sql-backup (E5-D13).
RUN mkdir -p /backup && chown 10001:0 /backup && chmod 0750 /backup
ENV HOME=/tmp MC_CONFIG_DIR=/tmp/.mc
USER 10001:0
ENTRYPOINT ["/usr/local/bin/backup.sh"]
