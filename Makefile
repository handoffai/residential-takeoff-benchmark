# ──────────────────────────────────────────────────────────────────────────
#  Handoff · PDF → Construction Takeoff Benchmark
#  Run `make` (or `make help`) to see everything you can do.
# ──────────────────────────────────────────────────────────────────────────

SHELL := /bin/bash

# Model for `make run` / `make offline`. Override: make run MODEL=openai/gpt-5.5
MODEL   ?= anthropic/claude-opus-4-7
# Task slug for `make offline`. Override: make offline TASK=bp2-framing
TASK    ?= bp2-drywall
# Rewards path for `make convert` / `make leaderboard` (a .jsonl file or a dir)
REWARDS ?=

.DEFAULT_GOAL := help
.PHONY: help setup viewer build tasks run offline convert leaderboard clean

help: ## Show this menu (default)
	@echo ""
	@echo "  Handoff · PDF → Takeoff Benchmark — run as 'make <target>':"
	@echo ""
	@grep -hE '^[a-zA-Z_-]+:.*## ' $(MAKEFILE_LIST) | sort | \
		awk 'BEGIN {FS = ":.*## "}; {printf "    \033[1;32m%-13s\033[0m %s\n", $$1, $$2}'
	@echo ""
	@echo "  e.g.  make run MODEL=openai/gpt-5.5   ·   make offline TASK=bp2-framing"
	@echo ""

setup: ## Install all deps (viewer + Harbor)
	npm install
	cd harbor && uv sync

viewer: ## Start the read-only leaderboard UI at localhost:3000
	npm install
	npm run dev

build: ## Production-build the viewer
	npm run build

tasks: ## Render the blueprints in harbor/inputs/ into Harbor tasks
	cd harbor && python scripts/build-tasks.py

run: ## Run the full Harbor benchmark sweep (MODEL=...)
	@echo "  Running the benchmark with model: $(MODEL)"
	@echo ""
	cd harbor && harbor run -p tasks/ -a handoff -m $(MODEL)

offline: ## Smoke-test one task without Docker (TASK=, MODEL=)
	cd harbor && scripts/run-offline.sh $(TASK) $(MODEL)

convert: ## Convert a Harbor run's rewards into a UI run (REWARDS=...)
	@test -n "$(REWARDS)" || { echo "Usage: make convert REWARDS=<rewards.jsonl|dir>"; exit 1; }
	node scripts/harbor-to-runs.mjs "$(REWARDS)"
	@echo "  Done — open the viewer (make viewer) and filter by the 'local-run' tag."

leaderboard: ## Aggregate rewards into leaderboard.json (REWARDS=...)
	@test -n "$(REWARDS)" || { echo "Usage: make leaderboard REWARDS=<rewards.jsonl>"; exit 1; }
	cd harbor && python metric.py -i "$(REWARDS)" -o leaderboard.json && cat leaderboard.json

clean: ## Remove build output, generated tasks, and local runs (keeps baseline/)
	rm -rf .next harbor/tasks harbor/leaderboard.json
	find runs -mindepth 1 ! -name .gitkeep -delete
	@echo "  Cleaned. baseline/ and harbor/inputs/ are untouched."
