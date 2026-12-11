# Builds the bug report receiver. The context is this directory:
#
#   docker build -t freelens-reports:dev --build-arg VERSION=dev reports-server

FROM --platform=$BUILDPLATFORM golang:1.27.4 AS build
ARG TARGETOS
ARG TARGETARCH
ARG VERSION=dev
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" -o /out/freelens-reports ./cmd/freelens-reports

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/freelens-reports /freelens-reports
USER 65532:65532
ENTRYPOINT ["/freelens-reports"]
