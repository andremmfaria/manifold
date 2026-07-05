# Manifold root Makefile

VERSION := $(shell cat VERSION)
export SETUPTOOLS_SCM_PRETEND_VERSION := $(VERSION)

.PHONY: help setup install dev dev-worker build test lint format clean docker-up docker-down docker-up-dev ci-check version

# ──────────────────────────────────────────────────────────
# Help
# ──────────────────────────────────────────────────────────
help:
	@echo "Manifold development targets:"
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | \
	 awk 'BEGIN {FS = ":.*?## "}; {printf "  %-25s %s\n", $$1, $$2}'

# ──────────────────────────────────────────────────────────
# Setup
# ──────────────────────────────────────────────────────────
setup: install-backend install-frontend ## Install all dependencies
	@cp -n .env.example .env || true
	@echo "✓ Setup complete. The Docker stacks run with built-in defaults;"
	@echo "  edit .env only to override secrets or add providers."

install-backend: ## Install backend dependencies (npm workspaces: api + backend)
	npm install

install-frontend: ## Install frontend dependencies (npm)
	cd frontend && npm ci

# ──────────────────────────────────────────────────────────
# Development servers
# ──────────────────────────────────────────────────────────
dev-backend: ## Start backend dev server (hot reload)
	npm run dev -w backend

dev-frontend: ## Start frontend dev server
	cd frontend && npm run dev

dev-worker: ## Start BullMQ worker + scheduler (hot reload)
	npx tsx watch backend/src/jobs/tasker.ts

dev: ## Start all services (requires tmux or parallel; shows combined log)
	@echo "Run in separate terminals: make dev-backend / make dev-frontend / make dev-worker"
	@echo "Or the standalone Docker dev stack: make docker-up-dev"

# ──────────────────────────────────────────────────────────
# Database
# ──────────────────────────────────────────────────────────
# Phase H (migration plan §8): cutover applies no new DDL (ADR #5) -- `db-migrate` now
# VERIFIES the target DB already matches the expected schema (schema-diff.ts) rather than
# applying one. Schema changes are ordinary MikroORM migrations from Phase I onward (post
# cutover); this Makefile has no `db-revision`/`db-downgrade` equivalent yet because no
# Phase I migration has landed at the time of this rename -- add them alongside that work.
db-migrate: ## Verify DB schema matches the expected baseline (was: run Alembic migrations)
	npx tsx backend/scripts/migrate-verify.ts

# ──────────────────────────────────────────────────────────
# Testing
# ──────────────────────────────────────────────────────────
test-backend: ## Run backend tests
	npm test -w backend

test-frontend: ## Run frontend tests
	cd frontend && npm run test

test: test-backend test-frontend ## Run all tests

ci-check: lint typecheck-backend typecheck-frontend test ## Full CI gate: lint + type-check + tests (mirrors GitHub Actions pipelines)

# ──────────────────────────────────────────────────────────
# Linting
# ──────────────────────────────────────────────────────────
# backend/package.json has no "lint" script and no ESLint config today (checked directly:
# no eslint.config.* / .eslintrc* / eslint devDependency in backend/package.json) -- unlike
# frontend, which has both. `typecheck-backend` (tsc) is the closest existing gate; a real
# lint-backend target needs an ESLint config added to the backend workspace first (not part of
# this rename).
lint-backend: typecheck-backend ## Backend has no ESLint config yet (see comment above) -- runs typecheck as the closest existing gate

lint-frontend: ## Lint frontend (eslint)
	cd frontend && npm run lint

lint: lint-backend lint-frontend ## Lint everything

# ──────────────────────────────────────────────────────────
# Formatting
# ──────────────────────────────────────────────────────────
format-frontend: ## Format frontend (prettier)
	cd frontend && npm run format

format: format-frontend ## Format everything (no backend formatter configured yet)

# ──────────────────────────────────────────────────────────
# Type checking
# ──────────────────────────────────────────────────────────
typecheck-backend: ## Type check backend (tsc)
	npm run typecheck -w backend

typecheck-frontend: ## Type check frontend (tsc)
	cd frontend && npm run typecheck

# ──────────────────────────────────────────────────────────
# Build
# ──────────────────────────────────────────────────────────
build-frontend: ## Build frontend for production
	cd frontend && npm run build

build-backend: ## Build backend (tsc, via turbo)
	npx turbo build --filter=@manifold/backend-node...

build: build-frontend build-backend ## Build everything

# ──────────────────────────────────────────────────────────
# Retired Python backend (backend-python-legacy/) — burn-in window only, see BURN-IN.md.
# Kept for rollback capability; delete this section along with the directory once the
# burn-in checklist passes.
# ──────────────────────────────────────────────────────────
install-backend-legacy: ## Install the retired Python backend's dependencies (uv)
	cd backend-python-legacy && uv sync

test-backend-legacy: ## Run the retired Python backend's tests
	cd backend-python-legacy && uv run pytest tests/ -v

lint-backend-legacy: ## Lint the retired Python backend (ruff)
	cd backend-python-legacy && uv run ruff check src/manifold/ tests/

# ──────────────────────────────────────────────────────────
# Docker
# ──────────────────────────────────────────────────────────
docker-build: ## Build Docker images
	docker compose build

docker-up: ## Start Docker Compose stack
	docker compose up -d

docker-up-dev: ## Start standalone Docker Compose dev stack (no .env needed)
	docker compose -f docker-compose.dev.yml up --build

docker-down: ## Stop Docker Compose stack
	docker compose down

docker-logs: ## Follow Docker Compose logs
	docker compose logs -f

# ──────────────────────────────────────────────────────────
# Release helpers
# ──────────────────────────────────────────────────────────
version: ## Print current version from VERSION file
	@echo $(VERSION)

release-dry-run: ## Preview release changes (requires git tags)
	@echo "Current version: $$(git describe --tags --abbrev=0 2>/dev/null || echo 'no tags')"
	@echo "Commits since last tag:"
	@git log $$(git describe --tags --abbrev=0 2>/dev/null)..HEAD --oneline 2>/dev/null || git log --oneline -10

# ──────────────────────────────────────────────────────────
# Cleanup
# ──────────────────────────────────────────────────────────
clean: ## Remove build artifacts
	rm -rf backend/dist/ backend/src/generated/ api/dist/ node_modules/
	rm -rf backend-python-legacy/.venv/ backend-python-legacy/htmlcov/
	rm -rf frontend/dist/ frontend/node_modules/ frontend/src/generated/
	find . -type d -name __pycache__ -exec rm -rf {} + 2>/dev/null || true
	find . -name "*.pyc" -delete 2>/dev/null || true
