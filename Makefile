.PHONY: dev-infra dev-api dev-web dev-launcher test-go test-ts build-go build-ts

dev-infra:
	docker compose -f infra/docker-compose.dev.yml up -d

dev-api:
	cd apps/platform-api && go run .

dev-launcher:
	cd apps/desktop-launcher && go run .

dev-web:
	pnpm dev:web

GO_MODULES := ./packages/protocol/... ./packages/redaction/... ./apps/platform-api/... ./apps/desktop-launcher/... ./containers/preview-gateway/...

test-go:
	go test $(GO_MODULES)

build-go:
	go build ./apps/platform-api/... ./apps/desktop-launcher/... ./containers/preview-gateway/...

test-ts:
	pnpm test:ts

build-ts:
	pnpm build:ts
