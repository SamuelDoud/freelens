# Builds the Freelens server image. The context is the repository root, because the server shares
# the pod rows package of freelens/rows-service:
#
#   docker build -f server/Dockerfile --build-arg VERSION=2.9.0 -t ghcr.io/samueldoud/freelens-server:2.9.0 .

FROM --platform=$BUILDPLATFORM golang:1.27.4 AS build
ARG TARGETOS
ARG TARGETARCH
ARG VERSION=dev
WORKDIR /src
COPY freelens/rows-service/go.mod freelens/rows-service/go.sum freelens/rows-service/
COPY server/go.mod server/go.sum server/
RUN cd server && go mod download
COPY freelens/rows-service/ freelens/rows-service/
COPY server/ server/
RUN cd server && CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" -o /out/freelens-server ./cmd/freelens-server

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/freelens-server /freelens-server
USER 65532:65532
ENTRYPOINT ["/freelens-server"]
