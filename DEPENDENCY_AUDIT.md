# FmgMake dependency audit

## Package sources

The 26 tracked package manifests declare **zero external Git dependencies**. There are no Git submodules or `.gitmodules` files. The dependency declarations contain no `git+`, `github:`, or GitHub archive URLs. `@formbricks/hub` (the Hub SDK) and `@formbricks/js` (the survey SDK) remain pinned npm registry packages installed through pnpm. The repository retains its existing lockfiles and workspace package names.

## Outbound services

- Usage updates to `https://ee.formbricks.com` require `FMGMAKE_TELEMETRY_ENABLED=1`. Development and E2E builds skip usage reporting. Review any reporting terms that apply to a separately acquired Enterprise license.
- PostHog requests to `https://eu.i.posthog.com` require `NEXT_PUBLIC_POSTHOG_API_KEY`. For browser events through `/ingest`, set the key at build time and runtime. The documentation site has its own analytics configuration and ships with PostHog disabled.
- Enterprise license checks require an Enterprise license key. `ENTERPRISE_LICENSE_SERVER_URL` can select an official verification origin. Development also accepts a loopback origin.
- Hub and taxonomy are optional services. Enable the Compose `hub` or `taxonomy` profile and supply full references in `HUB_IMAGE` and `TAXONOMY_IMAGE` as applicable. Hub-backed analytics also need Cube configured for the database containing Hub tables.

## Images and release assets

Production Compose builds the web, migrations, and authorization services from `apps/web/Dockerfile` under the `ghcr.io/archivv-nptel/fmgmake:latest` tag. It builds Cube from `docker/cube-image/Dockerfile` under `ghcr.io/archivv-nptel/fmgmake-cube:latest`. These tags identify the local build outputs. Helm users need images published to a registry their cluster can access.

The Cube build installs npm dependencies and fetches the platform-specific native module from a [cube-js/cube release](https://github.com/cube-js/cube/releases). It checks the download against the pinned `docker/cube-image/native.sha256` before extracting it. This is a verified release artifact download.

## Licenses

- The [root license](LICENSE) covers the AGPLv3 core and identifies carve-outs for upstream MIT packages and third-party components. Follow the license in each package or component.
- [Enterprise code](apps/web/modules/ee/LICENSE) retains its separate license and upstream copyright. Rebranding does not change its terms.
