# syntax=docker/dockerfile:1
ARG GO_VERSION=1.26
FROM --platform=$BUILDPLATFORM golang:${GO_VERSION}-alpine AS builder
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY . .
ARG VERSION=dev
ARG COMMIT=unknown
ARG DATE=unknown
ARG TARGETOS
ARG TARGETARCH
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath \
    -ldflags="-s -w -X github.com/daknoblo/transfer/internal/version.Version=${VERSION} -X github.com/daknoblo/transfer/internal/version.Commit=${COMMIT} -X github.com/daknoblo/transfer/internal/version.Date=${DATE}" \
    -o /out/transfer ./cmd/transfer
RUN mkdir -p /out/data

FROM gcr.io/distroless/static:nonroot
WORKDIR /app
COPY --from=builder /out/transfer /app/transfer
COPY --from=builder --chown=65532:65532 /out/data /data
ENV TRANSFER_ADDR=:8080 TRANSFER_DATA_DIR=/data \
    TZ=Europe/Berlin TMPDIR=/data SQLITE_TMPDIR=/data
EXPOSE 8080
VOLUME ["/data"]
USER 65532:65532
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["/app/transfer", "-healthcheck"]
ENTRYPOINT ["/app/transfer"]
