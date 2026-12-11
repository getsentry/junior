# Install the tools that the scripts and fastlane lanes in this folder use.
.PHONY: init
init:
	brew bundle --file=Brewfile
	rbenv install --skip-existing
	rbenv exec bundle install

# Put the match development certificate and profile on this Mac, for device builds.
.PHONY: signing
signing:
	rbenv exec bundle exec fastlane match development

# Generate Junior.xcodeproj from project.yml, or from the spec that
# JUNIOR_IOS_SPEC names (Modules/README.md).
.PHONY: xcodegen
xcodegen:
	xcodegen generate --spec "$${JUNIOR_IOS_SPEC:-project.yml}"

# Generate the project and open it in Xcode.
.PHONY: xcode
xcode: xcodegen
	open Junior.xcodeproj

# Send TestFlight build BUILD to External Testers with .github/workflows/ios-promote.yml.
# DRY_RUN=1 only prints the notes. Example: make promote BUILD=59
.PHONY: promote
promote:
	@test -n "$(BUILD)" || { echo "usage: make promote BUILD=<number> [DRY_RUN=1]" >&2; exit 2; }
	gh workflow run ios-promote.yml --repo getsentry/junior -f build="$(BUILD)" -f dry_run=$(if $(DRY_RUN),true,false)
