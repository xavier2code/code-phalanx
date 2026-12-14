FROM golang:1.24-alpine AS builder
WORKDIR /src
COPY go.work ./
COPY packages/protocol ./packages/protocol
COPY containers/preview-gateway ./containers/preview-gateway
RUN cd containers/preview-gateway && CGO_ENABLED=0 go build -o /out/preview-gateway .

FROM alpine:3.21
COPY --from=builder /out/preview-gateway /usr/local/bin/preview-gateway
EXPOSE 8081
ENTRYPOINT ["/usr/local/bin/preview-gateway"]
