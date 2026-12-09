### Fixed
- The image build's profile check (`fork/deploy/check-setup-profile.sh`) expects one fork bundle layer per shipped `fork/bundles/*/package.json` instead of a hard-coded 19, so adding a bundle no longer fails `Fork image` and the deploy that waits for it (the family WeChat bundle made it 20; 2026-12-08).
