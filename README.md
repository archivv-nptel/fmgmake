# FmgMake

## Standalone snapshot

FmgMake is a standalone survey platform fork that preserves Formbricks' upstream attribution and licenses. It was adapted on
2026-11-26 from upstream commit `1104f2c6a8ebf706e27ae5aa69ceca1884d6d95d` with local Docker build
instructions and GitHub Actions settings for this repository.

```sh
git clone https://github.com/archivv-nptel/fmgmake.git
cd fmgmake
```

See [STANDALONE.md](STANDALONE.md) for the pinned toolchain, local development and Docker setup,
environment variables, and workflow changes.

## About FmgMake

<img width="1527" alt="formbricks-sneak" src="https://github-production-user-asset-6210df.s3.amazonaws.com/675065/249441967-ccb89ea3-82b4-4bf2-8d2c-528721ec313b.png">

FmgMake provides a free and open source surveying platform. Gather feedback at every point in the user journey with beautiful in-app, website, link and email surveys. Build on top of Formbricks or leverage prebuilt data analysis capabilities.

## 💪 Mission: Empower your team, craft an irresistible experience.

FmgMake is both a free and open source survey platform - and a privacy-first experience management platform. Use in-app, website, link and email surveys to gather user and customer insights at every point of their journey. Use the optional analytics integrations or build your own. Life's too short for mediocre UX.

### Table of Contents

- [Features](#features)

- [Getting Started](#getting-started)

- [Self-hosting FmgMake](#self-hosting-fmgmake)

- [Development](#development)

- [Contribution](#contribution)

- [Contact](#contact-us)

- [Security](#security)

- [License](#license)

<a id="features"></a>

### Features

- 📲 Create **conversion-optimized surveys** with our no-code editor with several question types.

- 📚 Choose from a variety of best-practice **templates**.

- 👩🏻 Launch and **target your surveys to specific user groups** without changing your application code.

- 🔗 Create shareable **link surveys**.

- 👨‍👩‍👦 Invite your organization members to **collaborate** on your surveys.

- 🔌 Integrate FmgMake with **Slack, Notion, Zapier, n8n and more**.

- 🔒 All **open source**, transparent and self-hostable.

### Built on Open Source

- 💻 [Typescript](https://www.typescriptlang.org/)

- 🚀 [Next.js](https://nextjs.org/)

- ⚛️ [React](https://reactjs.org/)

- 🎨 [TailwindCSS](https://tailwindcss.com/)

- 📚 [Prisma](https://prisma.io/)

- 🔒 [Auth.js](https://authjs.dev/)

- 🧘‍♂️ [Zod](https://zod.dev/)

- 🐛 [Vitest](https://vitest.dev/)

<a id="getting-started"></a>

## Getting started

### Self-hosting FmgMake

Build the application and Cube locally from this checkout. The [Docker guide](docs/self-hosting/setup/docker.mdx) covers production Compose, required settings, and optional Hub and taxonomy profiles. See the [dependency audit](DEPENDENCY_AUDIT.md) for registry, endpoint, and license details.

<a id="development"></a>

## 👨‍💻 Development

### Prerequisites

Here is what you need to run FmgMake:

- [Node.js](https://nodejs.org/en) - use the version range in [`package.json`](./package.json) or the pinned version in [`.nvmrc`](./.nvmrc)

- [Pnpm](https://pnpm.io/)

- [Docker](https://www.docker.com/) - to run the local development stack, including PostgreSQL, SpiceDB, MailHog, Valkey, RustFS and Cube. Hub and taxonomy are optional

### Local Setup

1. Install dependencies:

   ```bash
   pnpm install
   ```

2. Start the local development stack and app:

   ```bash
   pnpm go
   ```

   `pnpm go` runs `pnpm db:up` first. That command creates `.env` from `.env.example` when needed, generates the required local secrets, and starts the Docker services from `docker-compose.dev.yml`.

3. Open [http://localhost:3000](http://localhost:3000).

<a id="contribution"></a>

## ✍️ Contribution

We are very happy if you are interested in contributing to FmgMake 🤗

Here are a few options:

- Star this repo.

- Create issues every time you feel something is missing or goes wrong.

- Upvote issues with 👍 reaction so we know what the demand for a particular issue is to prioritize it within the roadmap.

- Note: For the time being, we can only facilitate code contributions as an exception.

## All Thanks To Our Contributors

<a href="https://github.com/formbricks/formbricks/graphs/contributors">

<img src="https://contrib.rocks/image?repo=formbricks/formbricks" />

</a>

## Thanks

Formbricks is supported by the following companies who provide us with their tools for free as part of their open-source support:

<a href="https://www.chromatic.com/"><img src="https://user-images.githubusercontent.com/321738/84662277-e3db4f80-af1b-11ea-88f5-91d67a5e59f6.png" width="153" height="30" alt="Chromatic" /></a>
&nbsp;&nbsp;&nbsp;&nbsp;
<a href="https://sentry.io/"><img src="https://github.com/user-attachments/assets/d743ffd4-b575-4802-a29a-10136be9227e" width="150" height="30" alt="Sentry" /></a>

<a id="contact-us"></a>

## 📆 Contact us

Let's have a chat about your survey needs and get you started.

<a href="https://cal.com/johannes/onboarding?utm_source=banner&utm_campaign=oss"><img alt="Book us with Cal.com" src="https://cal.com/book-with-cal-dark.svg" /></a>

<a id="security"></a>

## 🔒 Security

We take security very seriously. If you come across any security vulnerabilities, please disclose them by sending an email to security@formbricks.com. We appreciate your help in making our platform as secure as possible and are committed to working with you to resolve any issues quickly and efficiently. Please note that we do not offer bug bounties or any other payment for security reports, but we are happy to credit you in the release notes for the fix on request. See [`SECURITY.md`](./SECURITY.md) for more information.

<a id="license"></a>

## 👩‍⚖️ License

### The AGPL Formbricks Core

The Formbricks core application is licensed under the [AGPLv3 Open Source License](./LICENSE). The core application is fully functional and includes everything you need to design & run link surveys, website surveys and in-app surveys. You can use the software for free for personal and commercial use. You're also allowed to create and distribute modified versions as long as you document the changes you make incl. date. The AGPL license requires you to publish your modified version under the AGPLv3 license as well.

### The Enterprise Edition

Additional to the AGPL licensed Formbricks core, this repository contains code licensed under an Enterprise license. The [code](./apps/web/modules/ee) and [license](./apps/web/modules/ee/LICENSE) for the enterprise functionality can be found in the `/apps/web/modules/ee` folder of this repository. This additional functionality is not part of the AGPLv3 licensed Formbricks core and is designed to meet the needs of larger teams and enterprises. This advanced functionality is already included in the Docker images, but you need an [Enterprise License Key](https://formbricks.com/docs/self-hosting/enterprise) to unlock it.

### White-Labeling Formbricks and Other Licensing Needs

We currently do not offer Formbricks white-labeled. That means that we don't sell a license which let's other companies resell Formbricks to third parties under their name nor take parts (like the survey editor) out of Formbricks to add to their own software products. Any other needs? [Send us an email](mailto:hola@formbricks.com).

### Why charge for Enterprise Features?

The Enterprise Edition allows us to fund the development of Formbricks sustainably. It guarantees that the free and open-source surveying infrastructure we're building will be around for decades to come. 
