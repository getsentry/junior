SHELL := /bin/bash -o pipefail

.PHONY: help
help: ## Show this help. It is the default task.
	@awk -F ':.*## ' \
		'BEGIN { print "Usage: make <task>\n\nEach task saves its output to <task>.log.\n\nTasks:" } \
		/^[a-z-]+:.*## / { printf "  %-12s %s\n", $$1, $$2 }' \
		$(MAKEFILE_LIST) 2>&1 | tee $@.log

.PHONY: init
init: ## Install the tools that the scripts and fastlane lanes in this folder use.
	{ brew bundle --file=Brewfile && \
		rbenv install --skip-existing && \
		rbenv exec bundle install; } 2>&1 | tee $@.log

.PHONY: signing
signing: ## Put the match development certificate and profile on this Mac, for device builds. Set MATCH_PASSWORD.
	rbenv exec bundle exec fastlane match development 2>&1 | tee $@.log

.PHONY: xcodegen
xcodegen: ## Generate Junior.xcodeproj from project.yml, or from the spec in JUNIOR_IOS_SPEC=<file> (Modules/README.md).
	xcodegen generate --spec "$${JUNIOR_IOS_SPEC:-project.yml}" 2>&1 | tee $@.log

.PHONY: xcode
xcode: xcodegen ## Generate the project and open it in Xcode.
	open Junior.xcodeproj 2>&1 | tee $@.log

.PHONY: mock-server
mock-server: ## Build the dashboard and run the mock server on http://127.0.0.1:4317, or on PORT=<port>. Ctrl-C stops it.
	{ pnpm --filter "@sentry/junior-dashboard..." run build && \
		node scripts/mock-server.mjs; } 2>&1 | tee $@.log

.PHONY: beta
beta: ## Start the iOS Beta workflow (ios-beta.yml) on the pushed current branch, or on REF=<branch>.
	{ ref="$${REF:-$$(git rev-parse --abbrev-ref HEAD)}" && \
		gh workflow run ios-beta.yml --ref "$$ref"; } 2>&1 | tee $@.log
