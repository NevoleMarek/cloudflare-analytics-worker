# Cloudflare Analytics Worker library

Install this local archive in a server project using Node.js 24 or later. It provides ESM and TypeScript declarations. Import Worker helpers from `cloudflare-analytics-worker/server` and the build-time plan generator from `cloudflare-analytics-worker/render`.

For a complete deployment, start from the [Worker template](https://github.com/NevoleMarek/cloudflare-analytics-worker/tree/05d2c1d6dbf0adbca57f062d5e612995b3e6cc2b). The archive does not deploy a Worker or provision resources.

When embedding the library, enable `nodejs_compat`, bind D1, and apply the [matching migrations](https://github.com/NevoleMarek/cloudflare-analytics-worker/tree/05d2c1d6dbf0adbca57f062d5e612995b3e6cc2b/migrations) before deployment. Follow the [Worker entry point](https://github.com/NevoleMarek/cloudflare-analytics-worker/blob/05d2c1d6dbf0adbca57f062d5e612995b3e6cc2b/src/index.ts) to configure authentication, register your plans and schedule receipt cleanup.
