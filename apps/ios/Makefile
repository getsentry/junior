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
