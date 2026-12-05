FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd ./cmd
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /portsiya ./cmd/api

FROM alpine:3.23
RUN apk add --no-cache ca-certificates
COPY --from=build /portsiya /usr/local/bin/portsiya
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/portsiya"]
