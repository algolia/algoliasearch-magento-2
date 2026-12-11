# Notes for Maintainers

### Testing
- CircleCI configuration lives in [`.circleci/config.yml`](.circleci/config.yml). The unit test matrix is defined in `workflows.magento-build-and-test-workflow`. To test a new PHP or Magento version, add it to the `php-version` and `magento-version` parameters and confirm that a matching `markoshust/magento-php:<php-version>-fpm` image is available.
- Quality tools can be upgraded in the [magento2-tools](https://github.com/algolia/magento2-tools) repository.
- CI is triggered on branches matching `^(feat|fix|chore)/MAGE.*`. A pull request from a fork will not start a build; push the change to a branch in this repository with a matching name when CI coverage is needed.
- Integration tests are not currently part of CI. Run them locally against a Magento environment before approving a PR.

### Approval Process
- All PRs need at least one approval from a maintainer, and all required checks need to pass before merging.
- Manually test all PRs to ensure quality, in addition to the automated checks.

### Release Process
Releases follow a branch-based flow. Development for an upcoming release is integrated on a `release/<version>-dev` branch.
- Prepare release notes covering all changes, and tag community members for their contributions.
- Raise a **bump** PR that updates the version numbers and merge it into the active release branch.
- If deploying as the HEAD release on Adobe Marketplace, once it has passed QA, merge the release branch into `main`. 
- Create the release and tag it with the release notes.

### Marketplace
Package the release before uploading it to the Magento Marketplace. Run `dev/release.sh` in the extension directory to create the zip file. This script is in active use; do not remove it as part of dev tooling cleanup.
